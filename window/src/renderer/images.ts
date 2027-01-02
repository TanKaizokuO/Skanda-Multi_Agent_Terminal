/**
 * Pictures in a terminal: Sixel and the iTerm2 protocol. Any program may send them, so each terminal has limits.
 * Over one of them a picture is left out, and the text goes on as if it had not been sent.
 */
import { ImageAddon } from '@xterm/addon-image'
import type { Terminal } from '@xterm/xterm'

/** The largest picture kept, as shown: 32 MB of memory. */
const PIXELS = 8_000_000
/** The longest side: a tall narrow picture would scroll by thousands of lines. */
const SIDE = 16_384
/** Memory for the pictures of one terminal, in MB. Then the oldest make room, and a pattern shows where they were. */
const STORAGE = 32
/**
 * The most data of one picture, as the program sends it: what is kept of a chat's output (`Replay::MAX` in the core).
 * A larger one would show only when the window keeps up with it, and would never come back.
 */
const BYTES = 4_000_000
/** After this long at pictures the terminal pauses, so that the window draws and reads keys in between. */
const STRETCH = 16

type Picture = HTMLCanvasElement | ImageBitmap
type Decoder = { width: number; height: number; release(): void }
/** What an addon handler answers: done, now or later. */
type Done = boolean | Promise<boolean>
/** The parts of the addon that the limits it does not have hang on. */
type Inside = {
  _storage: { addImage(picture: Picture): void }
  _handlers: {
    get(name: 'sixel'): { _dec: Decoder | undefined; unhook(success: boolean): Done }
    get(name: 'iip'): { end(success: boolean): Done }
  }
}

export function addImages(term: Terminal): ImageAddon {
  const images = new ImageAddon({
    // Before an iTerm2 picture is scaled to the pane, so that a photo of a camera still shows.
    pixelLimit: 2 * PIXELS,
    storageLimit: STORAGE,
    sixelSizeLimit: BYTES,
    // Of the file, which arrives as base64: four characters for three bytes.
    iipSizeLimit: (BYTES / 4) * 3,
  })
  term.loadAddon(images)
  guard(term, images)
  return images
}

function guard(term: Terminal, images: ImageAddon): void {
  const { _storage: storage, _handlers: handlers } = images as unknown as Inside
  const sixel = handlers.get('sixel')
  const iterm = handlers.get('iip')

  // The Sixel decoder is made in the background, and a picture that comes before it is lost. A replay into a new
  // terminal can be that early. It begins with a full reset, so the terminal waits there, for a second at most.
  const ready = (tries: number): Done => (sixel._dec || !tries ? false : new Promise((next) => setTimeout(() => next(ready(tries - 1)), 5)))
  term.parser.registerEscHandler({ final: 'c' }, () => ready(200))

  const add = storage.addImage.bind(storage)
  storage.addImage = (picture) => {
    // The addon lets an iTerm2 picture be scaled up to `pixelLimit`.
    if (picture.width * picture.height <= PIXELS) add(picture)
    else if ('close' in picture) picture.close()
  }

  // The addon makes a Sixel picture at once, and a few bytes can ask for millions of pixels. Thousands of them
  // would be one long piece of work that nothing gets between, so xterm is made to wait now and then.
  let paused = 0
  const pace = (done: Done): Done =>
    performance.now() - paused < STRETCH
      ? done
      : new Promise((next) => setTimeout(() => ((paused = performance.now()), next(done))))

  const unhook = sixel.unhook.bind(sixel)
  sixel.unhook = (success) => {
    // The addon makes the whole rectangle around all rows when it takes the picture. A row as wide as a screen and
    // then many of one dot make that gigabytes from a few bytes, so the sides are looked at first.
    const decoder = sixel._dec
    const over = !!decoder && (decoder.width * decoder.height > PIXELS || decoder.height > SIDE)
    if (over) decoder.release()
    return pace(unhook(success && !over))
  }

  const end = iterm.end.bind(iterm)
  iterm.end = (success) => {
    const done = end(success)
    // A broken file is left out like one over a limit.
    return done instanceof Promise ? done.catch(() => true) : done
  }
}
