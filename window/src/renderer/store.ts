/** What the window shows. Terminal output never comes here. */
import { useSyncExternalStore } from 'react'
import type { Connection, Editor, PageState, Theme } from '../shared/bridge'
import type { Failures, HistoryItem, Pull, Quick, State } from '../shared/protocol'
import type { Kind } from './kinds'
import { withoutPages, type Layout } from './layout'
import { FONT_SIZE, type Palette } from './theme'
import { readImported, type Choice } from './themes'

export type MenuItem = { label: string; run(): void }

/** A file that is open. Its text and undo are with the editor, in documents.ts. */
export type OpenFile = {
  /** The folder the core is asked to read and save it in. */
  root: string
  /** `refused`: there is no text to show, and `problem` says why. */
  status: 'loading' | 'ready' | 'refused'
  /** It has edits that are not saved. */
  dirty: boolean
  /** On disk it is no longer the file that was read. */
  disk: 'changed' | 'deleted' | null
  problem: string | null
  /** What its bytes are. Only pictures and PDFs are not text in the editor. */
  kind: Kind
  /** The whole of a picture or PDF, and the version it was read at. */
  bytes: { blob: Blob; version: string } | null
  /** Markdown, SVG, HTML or a diagram is shown as what it describes, not as its text. */
  formatted: boolean
  /** Counts the changes of the text, so that the formatted view follows. */
  edit: number
}

export type Dialog =
  | { type: 'switcher' }
  | { type: 'close' }
  | { type: 'settings' }
  | { type: 'stop'; chat: number }
  | { type: 'account'; chat: number }
  /** What the agent of the chat did on the desktop. */
  | { type: 'actions'; chat: number }
  | { type: 'discard'; chat: number } | { type: 'conflict'; chat: number; files: string[] }
  | { type: 'paste'; text: string; lines: number; chat: number }
  /** `found` is null while the log is read. */
  | { type: 'failures'; chat: number; found: Failures | null }
  /** Edits that would be lost: of the file whose pane closes, or with null of all, as the window closes. */
  | { type: 'unsaved'; path: string | null }

export type ActionId = 'newChat' | 'newHere' | 'switcher' | 'find' | 'close' | 'reopen' | 'sidebar' | 'splitRight' | 'splitDown' | 'closePane' | 'files' | 'web' | 'pick' | 'nextPane' | 'view'

export type View = {
  connection: Connection
  core: State | null
  /** The chat in the pane with the keyboard. It decides the tabs, the path and the history. */
  current: number | null
  /** The folders shown as several panes, the latest first. The one with the chat above is on screen. */
  layouts: Layout[]
  /** The files that are open, by path. */
  files: Record<string, OpenFile>
  /** The web pages in panes, by name. One that was never given an address is not here. */
  pages: Record<string, PageState>
  /** Something is dragged over the panes, and a web page would be in its way. */
  dragged: boolean
  /** The list of files. */
  filesOpen: boolean
  sidebarWidth: number
  sidebarHidden: boolean
  historyOpen: boolean
  /** Folders whose chats are hidden in the sidebar. */
  folded: string[]
  outsideOpen: boolean
  query: string
  history: HistoryItem[]
  /** The saved commands and prompts; null when an older core, which has none, still runs. */
  quick: Quick[] | null
  menu: { x: number; y: number; items: MenuItem[] } | null
  /** The box under the top line: `true` for the separate copy, `'pull'` for the pull request. */
  details: boolean | 'pull'
  /** The pull request of the chat it was asked for; null without one. */
  pull: (Pull & { chat: number }) | null
  dialog: Dialog | null
  renaming: { chat: number; where: 'side' | 'top' } | null
  theme: Theme
  maximized: boolean
  toast: string | null
  /** Counts what agents do on the desktop, so that an open list of it reads on. */
  acted: number
  fontSize: number
  /** The terminal's font by name; '' for the bundled one. */
  font: string
  palettes: Choice
  /** Palettes read from the user's theme files. */
  themes: Palette[]
  /** Letters the user has changed. */
  keys: Partial<Record<ActionId, string>>
  notifications: boolean
  /** Programs in a terminal may put text on the clipboard. */
  programsCopy: boolean
  editors: Editor[]
  /** `asked` counts how often it was opened. */
  find: { query: string; at: number; count: number; asked: number } | null
}

/** Remembered for the next start. */
const KEPT = ['sidebarWidth', 'sidebarHidden', 'folded', 'fontSize', 'keys', 'programsCopy', 'layouts', 'font', 'palettes', 'themes'] as const
const saved = readPrefs()

let view: View = {
  connection: { state: 'connecting' },
  core: null,
  current: null,
  layouts: withoutPages(saved.layouts ?? []),
  files: {},
  pages: {},
  dragged: false,
  // Closed at every start.
  filesOpen: false,
  sidebarWidth: saved.sidebarWidth ?? 256,
  sidebarHidden: saved.sidebarHidden ?? false,
  // Closed at every start.
  historyOpen: false,
  folded: saved.folded ?? [],
  outsideOpen: false,
  query: '',
  acted: 0,
  history: [],
  quick: null,
  menu: null,
  details: false,
  pull: null,
  dialog: null,
  renaming: null,
  theme: 'system',
  maximized: false,
  toast: null,
  fontSize: saved.fontSize ?? FONT_SIZE,
  font: typeof saved.font === 'string' ? saved.font : '',
  palettes: { light: saved.palettes?.light, dark: saved.palettes?.dark },
  themes: readImported(saved.themes),
  keys: saved.keys ?? {},
  notifications: true,
  programsCopy: saved.programsCopy ?? true,
  editors: [],
  find: null,
}

const listeners = new Set<() => void>()

export const get = (): View => view

export function set(patch: Partial<View>): void {
  view = { ...view, ...patch }
  if (KEPT.some((name) => name in patch)) writePrefs()
  for (const listener of listeners) listener()
}

export const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** `pick` must return something already in the view, not a new object. */
export const useView = <T>(pick: (view: View) => T): T => useSyncExternalStore(subscribe, () => pick(view))

function readPrefs(): Partial<View> {
  try {
    return JSON.parse(localStorage.getItem('prefs') ?? '{}') as Partial<View>
  } catch {
    return {}
  }
}

function writePrefs(): void {
  localStorage.setItem('prefs', JSON.stringify(Object.fromEntries(KEPT.map((name) => [name, view[name]]))))
}
