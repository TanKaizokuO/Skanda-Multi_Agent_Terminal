/** What the window shows. Terminal output never comes here. */
import { useSyncExternalStore } from 'react'
import type { Connection, Editor, Theme } from '../shared/bridge'
import type { Failures, HistoryItem, Pull, Quick, State } from '../shared/protocol'
import type { Layout } from './layout'
import { FONT_SIZE } from './theme'

export type MenuItem = { label: string; run(): void }

export type Dialog =
  | { type: 'switcher' }
  | { type: 'close' }
  | { type: 'settings' }
  | { type: 'stop'; chat: number }
  | { type: 'discard'; chat: number } | { type: 'conflict'; chat: number; files: string[] }
  | { type: 'paste'; text: string; lines: number; chat: number }
  /** `found` is null while the log is read. */
  | { type: 'failures'; chat: number; found: Failures | null }

export type ActionId = 'newChat' | 'newHere' | 'switcher' | 'find' | 'close' | 'reopen' | 'sidebar' | 'splitRight' | 'splitDown' | 'closePane'

export type View = {
  connection: Connection
  core: State | null
  /** The chat in the pane with the keyboard. It decides the tabs, the path and the history. */
  current: number | null
  /** The folders shown as several panes, the latest first. The one with the chat above is on screen. */
  layouts: Layout[]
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
  fontSize: number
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
const KEPT = ['sidebarWidth', 'sidebarHidden', 'folded', 'fontSize', 'keys', 'programsCopy', 'layouts'] as const
const saved = readPrefs()

let view: View = {
  connection: { state: 'connecting' },
  core: null,
  current: null,
  layouts: saved.layouts ?? [],
  sidebarWidth: saved.sidebarWidth ?? 256,
  sidebarHidden: saved.sidebarHidden ?? false,
  // Closed at every start.
  historyOpen: false,
  folded: saved.folded ?? [],
  outsideOpen: false,
  query: '',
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
