/** What the window shows. Terminal output never comes here. */
import { useSyncExternalStore } from 'react'
import type { Connection, Theme } from '../shared/bridge'
import type { HistoryItem, State } from '../shared/protocol'

export type MenuItem = { label: string; run(): void }

export type Dialog =
  | { type: 'switcher' }
  | { type: 'close' }
  | { type: 'discard'; chat: number }
  | { type: 'paste'; text: string; lines: number; chat: number }

export type View = {
  connection: Connection
  core: State | null
  current: number | null
  sidebarWidth: number
  sidebarHidden: boolean
  historyOpen: boolean
  outsideOpen: boolean
  query: string
  history: HistoryItem[]
  menu: { x: number; y: number; items: MenuItem[] } | null
  details: boolean
  dialog: Dialog | null
  renaming: { chat: number; where: 'side' | 'top' } | null
  theme: Theme
  maximized: boolean
  toast: string | null
}

const saved = readPrefs()

let view: View = {
  connection: { state: 'connecting' },
  core: null,
  current: null,
  sidebarWidth: saved.sidebarWidth ?? 256,
  sidebarHidden: saved.sidebarHidden ?? false,
  historyOpen: saved.historyOpen ?? true,
  outsideOpen: false,
  query: '',
  history: [],
  menu: null,
  details: false,
  dialog: null,
  renaming: null,
  theme: 'system',
  maximized: false,
  toast: null,
}

const listeners = new Set<() => void>()

export const get = (): View => view

export function set(patch: Partial<View>): void {
  view = { ...view, ...patch }
  if ('sidebarWidth' in patch || 'sidebarHidden' in patch || 'historyOpen' in patch) writePrefs()
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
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
  const { sidebarWidth, sidebarHidden, historyOpen } = view
  localStorage.setItem('prefs', JSON.stringify({ sidebarWidth, sidebarHidden, historyOpen }))
}
