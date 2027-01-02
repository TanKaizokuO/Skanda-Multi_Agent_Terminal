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

export type AppEvent =
  | CoreEvent
  | { event: 'app.connection'; data: Connection }
  /** `unsaved`: ask about the edits first; else about the agents at work. */
  | { event: 'app.confirmClose'; data: { unsaved: boolean } }
  | { event: 'app.showChat'; data: { chat: number } }
  | { event: 'app.maximized'; data: { maximized: boolean } }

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
  retry(): void
}

/** Sent over the data port. Terminal bytes are never JSON. */
export type FromCore = [chat: number, bytes: Uint8Array]
export type ToCore = [chat: number, bytes: Uint8Array] | { chat: number; ack: number }

export const PORT_MESSAGE = 'data-port'
