import type { CoreEvent, Method, Requests } from './protocol'

export type Theme = 'system' | 'light' | 'dark'
export type ThemeFile = { name: string } & ({ text: string } | { error: string })

/** An editor found on this computer. */
export type Editor = { id: string; name: string }

export type Reply<T> = { ok: true; result: T } | { ok: false; code: string; message: string }

export type Connection =
  | { state: 'connecting' }
  | { state: 'connected' }
  /** `problem` is set once the core has failed for long enough to say so. */
  | { state: 'lost'; problem: string | null }

/** In pixels of the window. */
export type Box = { x: number; y: number; width: number; height: number }

/** A web page in a pane. All of it may be chosen by the page, except what is said otherwise. */
export type PageState = {
  page: string
  address: string
  title: string
  loading: boolean
  back: boolean
  forward: boolean
  zoom: number
  /** There is nothing to show: no page yet, or one that failed. */
  blank: boolean
  /** In words of the app. */
  problem: string | null
  /** The key of the chat whose agent may use it. */
  chat: string | null
  /** The user has stopped that agent. */
  stopped: boolean
  /** The agent is using it at this moment. */
  busy: boolean
  /** The next click of the user picks an element. */
  picking: boolean
}

/** What the user does with a web page. `open` makes it when there is none with that name. */
export type PageAction =
  | { do: 'open'; address: string }
  /** Where it is in the window; null takes it away, and it runs on. */
  | { do: 'place'; box: Box | null }
  | { do: 'zoom'; by: -1 | 0 | 1 }
  /** Lets the agent of a chat use it. */
  | { do: 'hand'; chat: number }
  /** Starts or ends the picking of an element, which comes with `app.picked`. */
  | { do: 'pick'; on: boolean }
  /** Gives it the keyboard, unless a key that came after `after` (see `app.key`) is still to be handled. */
  | { do: 'focus'; after: number }
  /** `full`: there was no room for the pane that an agent asked for. */
  | { do: 'back' | 'forward' | 'reload' | 'halt' | 'tools' | 'stop' | 'allow' | 'close' | 'full' }

export type AppEvent =
  | CoreEvent
  | { event: 'app.connection'; data: Connection }
  /** `unsaved`: ask about the edits first; else about the agents at work. */
  | { event: 'app.confirmClose'; data: { unsaved: boolean } }
  | { event: 'app.showChat'; data: { chat: number } }
  | { event: 'app.maximized'; data: { maximized: boolean } }
  | { event: 'app.page'; data: PageState }
  /** The agent of a chat, given by its key, needs a pane for this page. */
  | { event: 'app.openPage'; data: { page: string; chat: string } }
  /** The user picked an element: what it is, for an agent, with the page's words marked as such. */
  | { event: 'app.picked'; data: { page: string; text: string } }
  /** The user clicked in a web page. */
  | { event: 'app.pageFocus'; data: { page: string } }
  /** A key of the app was pressed in a web page. */
  | { event: 'app.key'; data: { count: number; key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean } }
  /** A key pressed while an HTML file has the keyboard, which the page would not hear. */
  | { event: 'app.frameKey'; data: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> }

/** What the preload puts on `window.app`. */
export type Bridge = {
  platform: NodeJS.Platform
  testing: boolean
  ready(): Promise<{ connection: Connection; theme: Theme; maximized: boolean; notifications: boolean; editors: Editor[] }>
  request<M extends Method>(method: M, params: Requests[M][0]): Promise<Reply<Requests[M][1]>>
  onEvent(listener: (event: AppEvent) => void): () => void
  window(action: 'minimize' | 'maximize' | 'close'): void
  /** `discard`: close although edits are not saved. */
  closeAnswer(answer: 'keep' | 'stop' | 'cancel' | 'discard'): void
  /** Whether the page holds edits of files that are not saved. */
  setUnsaved(unsaved: boolean): void
  chooseFolder(): Promise<string | null>
  /** Where a dropped file is on disk, or '' when there is no file behind it. */
  filePath(file: File): string
  readClipboard(): Promise<string>
  writeClipboard(text: string): void
  openLink(url: string): void
  setTheme(theme: Theme): void
  /** A theme file the user picks: its base name and text, or why it was not read. Null when none was picked. */
  importTheme(): Promise<ThemeFile | null>
  setNotifications(on: boolean): void
  /** Opens a folder in the file manager, or in the editor with this id. */
  openFolder(path: string, editor: string | null): Promise<boolean>
  /** Takes the text of an HTML file and gives the address at which a frame can show it, once. */
  showHtml(text: string): Promise<string>
  /** Opens an HTML file in the system browser, once the core has said where it really is. */
  openInBrowser(root: string, path: string): Promise<Reply<unknown>>
  retry(): void
  page(id: string, action: PageAction): void
  /** A picture (JPEG) of a web page that is on screen. */
  pagePicture(id: string): Promise<Uint8Array | null>
  /** The app's keys that hold in a web page too: letters, and the digits up to the number of tabs. */
  pageKeys(letters: string, tabs: number): void
}

/** Sent over the data port. Terminal bytes are never JSON. */
export type FromCore = [chat: number, bytes: Uint8Array]
export type ToCore = [chat: number, bytes: Uint8Array] | { chat: number; ack: number }

export const PORT_MESSAGE = 'data-port'
