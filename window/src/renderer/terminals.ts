/**
 * The terminals. The most recently shown ones stay alive for instant switching;
 * the others are dropped and replayed by the core when shown again. Nothing
 * here passes through React.
 */
import { FitAddon } from '@xterm/addon-fit'
import type { ImageAddon } from '@xterm/addon-image'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import type { FromCore, ToCore } from '../shared/bridge'
import type { Method, Requests } from '../shared/protocol'
import { addImages } from './images'
import { WHOLE, type Box } from './layout'
import { copiedText } from './paste'
import { family, fontTrouble } from './fonts'
import { FONT, FONT_SIZE, LINE_HEIGHT, type Palette } from './theme'
import { chosenPalette, PANE_VARS, paneColors, searchMarks, terminalTheme, type Choice } from './themes'

/** As many again as are on screen, so that going between two folders with panes is instant too. */
const alive = (onScreen: number) => Math.max(4, onScreen * 2)
/** The most output given to xterm in one piece: a few milliseconds of parsing. */
const SLICE = 64 << 10
/** The same for a terminal without the keyboard, where a key typed elsewhere may be waiting. */
const TURN = 16 << 10
/** The time between their turns while the user types. */
const BEAT = 50

type Size = { cols: number; rows: number }
/** A terminal on screen and its part of the room. */
export type Place = { chat: number; box: Box }

type Entry = {
  chat: number
  term: Terminal
  fit: FitAddon
  search: SearchAddon
  images: ImageAddon
  element: HTMLDivElement
  webgl: WebglAddon | null
  /** The size the core was last told. */
  told: Size | null
  attached: boolean
  /** Bytes that came for the terminal and are not yet drawn. */
  owed: number
  /** Those of them that xterm does not have yet. */
  queue: Uint8Array[]
}

/** Colours of the matches; xterm only takes them in this form. */
const FOUND = {
  dark: { matchBackground: '#4a3a22', matchOverviewRuler: '#8a6a3a', activeMatchBackground: '#b8742f', activeMatchColorOverviewRuler: '#f0a35d' },
  light: { matchBackground: '#f7e3cf', matchOverviewRuler: '#d9a877', activeMatchBackground: '#f0b27a', activeMatchColorOverviewRuler: '#bb5a14' },
}

type Send = <M extends Method>(method: M, params: Requests[M][0]) => Promise<unknown>

export class Terminals {
  /** Newest last. */
  private pool: Entry[] = []
  /** The one with the keyboard. */
  private current: Entry | null = null
  /** What belongs on screen. */
  private wanted: Place[] = []
  private asked = 0
  private host: HTMLElement | null = null
  private port: MessagePort | null = null
  private observer: ResizeObserver | null = null
  private frame = 0
  private resizeTimer = 0
  private resizedAt = 0
  /** Terminals without the keyboard that are at work on their piece, and the timer of their next one. */
  private turn = new Set<Entry>()
  private beat = 0
  private typedAt = -Infinity
  private readonly encoder = new TextEncoder()
  private readonly dark = matchMedia('(prefers-color-scheme: dark)')
  private fonts: Promise<unknown> | null = null
  private fontSize = FONT_SIZE
  private fontFamily = FONT
  private choice: Choice = {}
  private imported: Palette[] = []

  constructor(
    private readonly send: Send,
    private readonly openLink: (url: string) => void,
    private readonly paste: (text: string) => void,
    private readonly found: (at: number, count: number) => void,
    private readonly dropped: (files: File[]) => void,
    private readonly copied: (text: string) => void,
    /** The user went to another terminal on screen, with the mouse. */
    private readonly entered: (chat: number, again?: boolean) => void,
  ) {
    this.dark.addEventListener('change', () => this.paint())
  }

  private chosen(): Palette | undefined {
    return chosenPalette(this.dark.matches, this.choice, this.imported)
  }

  private theme() {
    return terminalTheme(this.dark.matches, this.chosen())
  }

  setPalettes(choice: Choice, imported: Palette[]): void {
    this.choice = choice
    this.imported = imported
    this.paint()
  }

  /** Every terminal, and around them and in the file panes the same colours. */
  private paint(): void {
    for (const { term } of this.pool) term.options.theme = this.theme()
    const room = this.host?.parentElement
    if (!room) return
    const chosen = this.chosen()
    const colors = chosen && paneColors(chosen.colors)
    for (const name of PANE_VARS) {
      if (colors) room.style.setProperty(name, colors[name]!)
      else room.style.removeProperty(name)
    }
    room.classList.toggle('paletted', !!chosen)
  }

  /** A font of the computer, or with '' the bundled one, which also stands in for one that is not there. */
  setFont(name: string): void {
    const font = name && !fontTrouble(name) ? `${family(name)}, ${FONT}` : FONT
    if (font === this.fontFamily) return
    this.fontFamily = font
    for (const { term } of this.pool) term.options.fontFamily = font
    this.resize()
  }

  private marks() {
    const chosen = this.chosen()
    return chosen ? searchMarks(chosen.colors) : this.dark.matches ? FOUND.dark : FOUND.light
  }

  /** Text must be measured with the real font, or every cell is the wrong size. */
  loadFonts(): Promise<unknown> {
    return (this.fonts ??= Promise.all(
      ['400', '700'].map((weight) => document.fonts.load(`${weight} ${FONT_SIZE}px "JetBrains Mono Variable"`)),
    ))
  }

  setFontSize(size: number): void {
    if (size === this.fontSize) return
    this.fontSize = size
    for (const { term } of this.pool) term.options.fontSize = size
    this.resize()
  }

  /** Marks every match and goes to one: the latest while typing, then up or down from there. */
  find(text: string, by: -1 | 0 | 1): void {
    const search = this.current?.search
    if (!search) return
    if (!text) return search.clearDecorations()
    const options: ISearchOptions = { incremental: by === 0, decorations: this.marks() }
    if (by === 1) search.findNext(text, options)
    else search.findPrevious(text, options)
  }

  endFind(): void {
    this.current?.search.clearDecorations()
    this.current?.term.clearSelection()
  }

  setPort(port: MessagePort): void {
    this.port?.close()
    this.port = port
    port.onmessage = ({ data }: MessageEvent<FromCore>) => this.output(data[0], data[1])
  }

  mount(host: HTMLElement): () => void {
    this.host = host
    this.observer = new ResizeObserver(() => this.soon())
    this.observer.observe(host)
    this.paint()
    return () => {
      this.observer?.disconnect()
      this.clear()
      this.host = null
    }
  }

  /** The size a new shell should start with, when it will be shown at `box`. */
  size(box: Box = WHOLE): Size {
    const there = this.wanted.find((p) => same(p.box, box))
    const term = there && this.shown(there.chat)?.term
    if (term) return { cols: term.cols, rows: term.rows }
    const known = this.current?.element.querySelector<HTMLElement>('.xterm-screen')
    if (this.host?.clientWidth && this.current && known?.offsetWidth) {
      const probe = document.createElement('div')
      put(probe, box)
      this.host.append(probe)
      const { clientWidth, clientHeight } = probe
      probe.remove()
      const { cols, rows } = this.current.term
      const cell = known.getBoundingClientRect()
      return {
        cols: clamp(Math.floor((clientWidth - SCROLLBAR) / (cell.width / cols)), 2, 1000),
        rows: clamp(Math.floor(clientHeight / (cell.height / rows)), 1, 1000),
      }
    }
    const width = this.host?.clientWidth || 900
    const height = this.host?.clientHeight || 600
    return {
      cols: clamp(Math.floor((width * box.w - 36) / (this.fontSize * 0.6)), 20, 1000),
      rows: clamp(Math.floor((height * box.h - 24) / (this.fontSize * LINE_HEIGHT * 1.32)), 5, 1000),
    }
  }

  /** The terminal of a chat that is on screen. */
  private shown(chat: number): Entry | undefined {
    return this.wanted.some((p) => p.chat === chat) ? this.pool.find((e) => e.chat === chat) : undefined
  }

  /** Which chats belong on screen and where, and which of them has the keyboard. */
  show(places: Place[], at: number | null): void {
    this.wanted = places
    const mine = ++this.asked
    if (places.length) void this.loadFonts().then(() => mine === this.asked && this.host && this.arrange(at))
    else {
      for (const { element } of this.pool) element.hidden = true
      this.current = null
      this.focus()
    }
  }

  private arrange(at: number | null): void {
    const on = new Set(this.wanted.map((p) => p.chat))
    for (const entry of this.pool) if (!on.has(entry.chat)) entry.element.hidden = true
    // Those on screen count as the newest, and the one with the keyboard as the newest of all.
    const rank = (e: Entry) => (e.chat === at ? 2 : on.has(e.chat) ? 1 : 0)
    this.pool.sort((a, b) => rank(a) - rank(b))
    for (const { chat, box } of this.wanted) {
      let entry = this.pool.find((e) => e.chat === chat)
      if (!entry) {
        entry = this.recycle(chat) ?? this.create(chat)
        this.pool.push(entry)
      }
      put(entry.element, box)
      entry.element.hidden = false
      entry.fit.fit()
      const { cols, rows } = entry.term
      if (!entry.attached) {
        entry.attached = true
        entry.told = { cols, rows }
        void this.send('chat.attach', { chat, cols, rows })
      } else this.tell(entry)
    }
    this.pool.sort((a, b) => rank(a) - rank(b))
    // After panes were closed there are more than one terminal needs.
    while (this.pool.length > alive(this.wanted.length)) this.drop(this.pool[0]!, true)
    this.current = this.pool.find((e) => e.chat === at) ?? null
    if (this.current) this.flush(this.current)
    this.focus()
  }

  /** The same terminals at other places. The sizes follow in the next frame, as when the window changes. */
  place(places: Place[]): void {
    this.wanted = places
    for (const { chat, box } of places) {
      const entry = this.pool.find((e) => e.chat === chat)
      if (entry) put(entry.element, box)
    }
    this.soon()
  }

  /**
   * Once the pool is full the oldest terminal is wiped and handed to the next chat:
   * making a new one, with its graphics context, is most of the time a switch takes.
   * One with output still waiting to be drawn is dropped instead. One on screen is never taken.
   */
  private recycle(chat: number): Entry | null {
    if (this.pool.length < alive(this.wanted.length)) return null
    const entry = this.pool.find((e) => !this.wanted.some((p) => p.chat === e.chat))
    if (!entry) return null
    if (entry.owed) {
      this.drop(entry, true)
      return null
    }
    this.pool.splice(this.pool.indexOf(entry), 1)
    if (entry.attached) void this.send('chat.detach', { chat: entry.chat })
    entry.chat = chat
    entry.attached = false
    entry.told = null
    entry.term.reset()
    // The terminal's own reset does not reach the pictures. The replay's does, but is not here yet.
    entry.images.reset()
    return entry
  }

  private create(chat: number): Entry {
    const element = document.createElement('div')
    element.className = 'term'
    this.host!.append(element)
    const open = (event: MouseEvent, url: string) => {
      if (event.ctrlKey || event.metaKey) this.openLink(url)
    }
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      cursorInactiveStyle: 'outline',
      fontFamily: this.fontFamily,
      fontSize: this.fontSize,
      lineHeight: LINE_HEIGHT,
      scrollback: 10000,
      minimumContrastRatio: 3,
      rescaleOverlappingGlyphs: true,
      linkHandler: { activate: open },
      theme: this.theme(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const search = new SearchAddon()
    term.loadAddon(search)
    search.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (this.current?.term === term) this.found(resultIndex + 1, resultCount)
    })
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon(open))
    // OSC 52: a program puts text on the clipboard. Only the chat with the keyboard may, and no program is ever told what
    // is there, so a question gets no answer.
    term.parser.registerOscHandler(52, (data) => {
      const text = this.current?.term === term ? copiedText(data) : null
      if (text !== null) this.copied(text)
      return true
    })
    term.open(element)
    quietScrollbar(term)
    const images = addImages(term)
    // Ctrl+Backspace would arrive as Ctrl+H and delete one letter. As Ctrl+W it deletes the word,
    // in shells and in agents.
    // Shift+Enter would arrive as Enter and send the message. As Ctrl+J it starts a new line in
    // agents, and still runs the command in shells.
    term.attachCustomKeyEventHandler((event) => {
      if (event.altKey || event.metaKey || event.isComposing) return true
      const { key, ctrlKey, shiftKey } = event
      const sent = key === 'Backspace' && ctrlKey ? '\x17' : key === 'Enter' && shiftKey && !ctrlKey ? '\n' : null
      if (!sent) return true
      event.preventDefault()
      if (event.type === 'keydown') term.input(sent)
      return false
    })
    const entry: Entry = { chat, term, fit, search, images, element, webgl: null, told: null, attached: false, owed: 0, queue: [] }
    try {
      const webgl = new WebglAddon()
      // A lost graphics context leaves xterm's own slower renderer in its place.
      webgl.onContextLoss(() => {
        webgl.dispose()
        entry.webgl = null
      })
      term.loadAddon(webgl)
      entry.webgl = webgl
    } catch {
      // No WebGL here: the built-in renderer stays.
    }
    term.onData((data) => this.input(entry.chat, this.encoder.encode(data)))
    term.onBinary((data) => this.input(entry.chat, Uint8Array.from(data, (c) => c.charCodeAt(0))))
    // A click anywhere in a pane brings the keyboard there.
    element.addEventListener('focusin', () => this.enter(entry))
    // Every way of pasting goes through one door, which may ask first.
    element.addEventListener(
      'paste',
      (event) => {
        event.preventDefault()
        event.stopPropagation()
        this.paste(event.clipboardData?.getData('text/plain') ?? '')
      },
      true,
    )
    // Files from the file manager. Tabs and folders dragged inside the window carry no files, and pass by.
    element.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      element.classList.add('dropping')
    })
    element.addEventListener('dragleave', (event) => {
      if (!element.contains(event.relatedTarget as Node | null)) element.classList.remove('dropping')
    })
    element.addEventListener('drop', (event) => {
      element.classList.remove('dropping')
      const files = [...(event.dataTransfer?.files ?? [])]
      if (!files.length) return
      event.preventDefault()
      this.enter(entry)
      this.dropped(files)
    })
    return entry
  }

  private input(chat: number, bytes: Uint8Array): void {
    if (chat === this.current?.chat) this.typedAt = performance.now()
    for (let at = 0; at < bytes.length; at += 1 << 20) {
      this.port?.postMessage([chat, bytes.slice(at, at + (1 << 20))] satisfies ToCore)
    }
  }

  private ack(chat: number, bytes: number): void {
    if (bytes) this.port?.postMessage({ chat, ack: bytes } satisfies ToCore)
  }

  private output(chat: number, bytes: Uint8Array): void {
    const entry = this.pool.find((e) => e.chat === chat)
    if (!entry) return this.ack(chat, bytes.length)
    entry.owed += bytes.length
    // xterm yields between writes, never inside one, and a replay can be megabytes in one piece.
    const most = entry === this.current ? SLICE : TURN
    for (let at = 0; at < bytes.length; at += most) entry.queue.push(bytes.subarray(at, at + most))
    if (entry === this.current) this.flush(entry)
    else this.next()
  }

  private write(entry: Entry, part: Uint8Array, done?: () => void): void {
    entry.term.write(part, () => {
      done?.()
      // A dropped terminal has already paid back what it owed.
      if (entry.owed < part.length) return
      entry.owed -= part.length
      this.ack(entry.chat, part.length)
    })
  }

  /** The terminal with the keyboard gets all it has at once. */
  private flush(entry: Entry): void {
    for (const part of entry.queue.splice(0)) this.write(entry, part)
  }

  /**
   * The others take turns. While the user types, each gets one piece per beat and they draw together: in the frames
   * between, the echo of a key is drawn at once. Nobody typing, they go as fast as they can.
   */
  private next(): void {
    if (this.beat || this.turn.size) return
    const typing = performance.now() - this.typedAt < 1000
    this.beat = window.setTimeout(
      () => {
        this.beat = 0
        const waiting = this.pool.filter((e) => e.queue.length && e !== this.current)
        for (const entry of waiting) this.turn.add(entry)
        for (const entry of waiting) {
          const parts = entry.queue.splice(0, typing ? 1 : SLICE / TURN)
          parts.forEach((part, i) => this.write(entry, part, i === parts.length - 1 ? () => this.done(entry) : undefined))
        }
      },
      typing ? BEAT : 0,
    )
  }

  private done(entry: Entry): void {
    if (this.turn.delete(entry) && !this.turn.size && this.pool.some((e) => e.queue.length)) this.next()
  }

  private enter(entry: Entry): void {
    if (!this.shown(entry.chat)) return
    // The keyboard may come back from a file, with this terminal still the current one.
    if (entry === this.current) return this.entered(entry.chat, true)
    // At once, as a paste or a drop may follow in the same breath.
    this.current = entry
    this.flush(entry)
    this.entered(entry.chat)
  }

  private soon(): void {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => this.resize())
  }

  private resize(): void {
    if (!this.wanted.length || !this.host?.clientWidth) return
    for (const { chat } of this.wanted) this.shown(chat)?.fit.fit()
    // At most one size change every 60 ms reaches the shells, and always the last one.
    clearTimeout(this.resizeTimer)
    const wait = Math.max(0, this.resizedAt + 60 - performance.now())
    this.resizeTimer = window.setTimeout(() => {
      for (const { chat } of this.wanted) {
        const entry = this.shown(chat)
        if (entry) this.tell(entry)
      }
    }, wait)
  }

  private tell(entry: Entry): void {
    const { cols, rows } = entry.term
    if (!entry.attached || (entry.told?.cols === cols && entry.told.rows === rows)) return
    entry.told = { cols, rows }
    this.resizedAt = performance.now()
    void this.send('chat.resize', { chat: entry.chat, cols, rows })
  }

  private drop(entry: Entry, detach: boolean): void {
    this.pool.splice(this.pool.indexOf(entry), 1)
    if (this.current === entry) this.current = null
    this.ack(entry.chat, entry.owed)
    entry.owed = 0
    entry.queue = []
    if (detach && entry.attached) void this.send('chat.detach', { chat: entry.chat })
    // The addon goes first, so that its graphics context is freed at once.
    entry.webgl?.dispose()
    entry.term.dispose()
    // It will not say that it is done any more.
    this.done(entry)
    entry.element.remove()
  }

  /** The chat is gone. */
  remove(chat: number): void {
    const entry = this.pool.find((e) => e.chat === chat)
    if (entry) this.drop(entry, false)
  }

  /** The connection is gone: chat ids start again from the beginning. */
  clear(): void {
    while (this.pool.length) this.drop(this.pool[0]!, false)
    this.wanted = []
    this.asked++
  }

  /** Takes the keyboard when something that is not a terminal has it; false when none has. */
  elsewhere: (() => boolean) | null = null

  focus(): void {
    if (!this.elsewhere?.()) this.current?.term.focus()
  }

  /** For tests: the memory of the pictures of a terminal, in MB. */
  pictures(chat: number): number {
    return this.pool.find((e) => e.chat === chat)?.images.storageUsage ?? 0
  }

  /** For tests, which read other panes too. */
  terminal(chat: number): Terminal | null {
    return this.pool.find((e) => e.chat === chat)?.term ?? null
  }

  get active(): Terminal | null {
    return this.current?.term ?? null
  }

  get activeChat(): number | null {
    return this.current?.chat ?? null
  }

  selection(): string {
    return this.current?.term.getSelection() ?? ''
  }

  /** For tests. */
  report() {
    return {
      alive: this.pool.map((e) => e.chat),
      onScreen: this.wanted.map((p) => p.chat),
      webgl: !!this.current?.webgl,
      owed: this.pool.reduce((sum, e) => sum + e.owed, 0),
    }
  }
}

/**
 * xterm 6 shows its scrollbar and restarts a timer to hide it on every line that
 * scrolls past, which took a quarter of the time under heavy output. The bar
 * still shows under the pointer. There is no public switch, hence the reach inside;
 * if a later xterm moves it, only the speed-up is lost.
 */
function quietScrollbar(term: Terminal): void {
  type Inside = { _core?: { _viewport?: { _scrollableElement?: { setRevealOnScroll?(on: boolean): void } } } }
  ;(term as unknown as Inside)._core?._viewport?._scrollableElement?.setRevealOnScroll?.(false)
}

/** What the fit addon keeps free for the scrollbar. */
const SCROLLBAR = 14

/** Gives an element its part of the room. The stylesheet knows the margins, which a pane beside others has too. */
function put(element: HTMLElement, box: Box): void {
  element.classList.add('term')
  element.classList.toggle('paned', !same(box, WHOLE))
  for (const side of ['x', 'y', 'w', 'h'] as const) element.style.setProperty(`--${side}`, String(box[side]))
}

const same = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
