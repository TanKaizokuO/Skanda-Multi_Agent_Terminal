/**
 * The terminals. The most recently shown ones stay alive for instant switching;
 * the others are dropped and replayed by the core when shown again. Nothing
 * here passes through React.
 */
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import type { FromCore, ToCore } from '../shared/bridge'
import type { Method, Requests } from '../shared/protocol'
import { copiedText } from './paste'
import { DARK, FONT, FONT_SIZE, LIGHT, LINE_HEIGHT } from './theme'

const ALIVE = 4
/** The most output given to xterm in one piece: a few milliseconds of parsing. */
const SLICE = 64 << 10

type Size = { cols: number; rows: number }

type Entry = {
  chat: number
  term: Terminal
  fit: FitAddon
  search: SearchAddon
  element: HTMLDivElement
  webgl: WebglAddon | null
  /** The size the core was last told. */
  told: Size | null
  attached: boolean
  /** Bytes given to the terminal and not yet drawn. */
  owed: number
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
  private current: Entry | null = null
  /** The chat that belongs on screen. */
  private wanted: number | null = null
  private host: HTMLElement | null = null
  private port: MessagePort | null = null
  private observer: ResizeObserver | null = null
  private frame = 0
  private resizeTimer = 0
  private resizedAt = 0
  private readonly encoder = new TextEncoder()
  private readonly dark = matchMedia('(prefers-color-scheme: dark)')
  private fonts: Promise<unknown> | null = null
  private fontSize = FONT_SIZE

  constructor(
    private readonly send: Send,
    private readonly openLink: (url: string) => void,
    private readonly paste: (text: string) => void,
    private readonly found: (at: number, count: number) => void,
    private readonly dropped: (files: File[]) => void,
    private readonly copied: (text: string) => void,
  ) {
    this.dark.addEventListener('change', () => {
      for (const { term } of this.pool) term.options.theme = this.theme()
    })
  }

  private theme() {
    return this.dark.matches ? DARK : LIGHT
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
    const options: ISearchOptions = { incremental: by === 0, decorations: this.dark.matches ? FOUND.dark : FOUND.light }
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
    this.observer = new ResizeObserver(() => {
      cancelAnimationFrame(this.frame)
      this.frame = requestAnimationFrame(() => this.resize())
    })
    this.observer.observe(host)
    return () => {
      this.observer?.disconnect()
      this.clear()
      this.host = null
    }
  }

  /** The size a new shell should start with. */
  size(): Size {
    const term = this.current?.term
    if (term) return { cols: term.cols, rows: term.rows }
    const width = this.host?.clientWidth || 900
    const height = this.host?.clientHeight || 600
    return {
      cols: clamp(Math.floor((width - 36) / (this.fontSize * 0.6)), 20, 1000),
      rows: clamp(Math.floor((height - 24) / (this.fontSize * LINE_HEIGHT * 1.32)), 5, 1000),
    }
  }

  /** Which chat belongs on screen. */
  select(chat: number | null): void {
    this.wanted = chat
    if (chat !== null) void this.show(chat)
    else if (this.current) {
      this.current.element.hidden = true
      this.current = null
    }
  }

  private async show(chat: number): Promise<void> {
    await this.loadFonts()
    if (!this.host || this.wanted !== chat) return
    if (this.current?.chat === chat) return this.focus()
    let entry = this.pool.find((e) => e.chat === chat)
    if (this.current) this.current.element.hidden = true
    if (entry) {
      this.pool.splice(this.pool.indexOf(entry), 1)
      entry.element.hidden = false
    } else entry = this.recycle(chat) ?? this.create(chat)
    this.pool.push(entry)
    this.current = entry
    entry.fit.fit()
    const { cols, rows } = entry.term
    if (!entry.attached) {
      entry.attached = true
      entry.told = { cols, rows }
      void this.send('chat.attach', { chat, cols, rows })
    } else this.tell(entry)
    this.focus()
  }

  /**
   * Once the pool is full the oldest terminal is wiped and handed to the next chat:
   * making a new one, with its graphics context, is most of the time a switch takes.
   * One with output still waiting to be drawn is dropped instead.
   */
  private recycle(chat: number): Entry | null {
    if (this.pool.length < ALIVE) return null
    const entry = this.pool.shift()!
    if (entry.owed) {
      this.pool.unshift(entry)
      this.drop(entry, true)
      return null
    }
    if (entry.attached) void this.send('chat.detach', { chat: entry.chat })
    entry.chat = chat
    entry.attached = false
    entry.told = null
    entry.term.reset()
    entry.element.hidden = false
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
      fontFamily: FONT,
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
    // OSC 52: a program puts text on the clipboard. Only the chat on screen may, and no program is ever told what
    // is there, so a question gets no answer.
    term.parser.registerOscHandler(52, (data) => {
      const text = this.current?.term === term ? copiedText(data) : null
      if (text !== null) this.copied(text)
      return true
    })
    term.open(element)
    quietScrollbar(term)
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
    const entry: Entry = { chat, term, fit, search, element, webgl: null, told: null, attached: false, owed: 0 }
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
      this.dropped(files)
    })
    return entry
  }

  private input(chat: number, bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += 1 << 20) {
      this.port?.postMessage([chat, bytes.slice(at, at + (1 << 20))] satisfies ToCore)
    }
  }

  private ack(bytes: number): void {
    if (bytes) this.port?.postMessage({ ack: bytes } satisfies ToCore)
  }

  private output(chat: number, bytes: Uint8Array): void {
    const entry = this.pool.find((e) => e.chat === chat)
    if (!entry) return this.ack(bytes.length)
    entry.owed += bytes.length
    // xterm yields between writes, never inside one, and a replay can be megabytes in one piece.
    for (let at = 0; at < bytes.length; at += SLICE) {
      const part = bytes.subarray(at, at + SLICE)
      entry.term.write(part, () => {
        // A dropped terminal has already paid back what it owed.
        if (entry.owed < part.length) return
        entry.owed -= part.length
        this.ack(part.length)
      })
    }
  }

  private resize(): void {
    const entry = this.current
    if (!entry || !this.host?.clientWidth) return
    entry.fit.fit()
    // At most one size change every 60 ms reaches the shell, and always the last one.
    clearTimeout(this.resizeTimer)
    const wait = Math.max(0, this.resizedAt + 60 - performance.now())
    this.resizeTimer = window.setTimeout(() => this.current && this.tell(this.current), wait)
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
    this.ack(entry.owed)
    entry.owed = 0
    if (detach && entry.attached) void this.send('chat.detach', { chat: entry.chat })
    // The addon goes first, so that its graphics context is freed at once.
    entry.webgl?.dispose()
    entry.term.dispose()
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
    this.wanted = null
  }

  focus(): void {
    this.current?.term.focus()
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

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
