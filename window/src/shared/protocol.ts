/** Types of docs/PROTOCOL.md. */
export type Status = 'shell' | 'working' | 'needs_you' | 'idle' | 'finished' | 'exited'

export type Chat = {
  id: number
  /** Its place in the list. Missing from a core older than the tabs, which may still be running. */
  order?: number
  key: string
  title: string
  titleSet: boolean
  folder: string
  cwd: string
  agent: string | null
  status: Status
  untouched: boolean
  copy: null | { filesChanged: number; ready: boolean }
  /** Percent of the whole processor, only while it is heavy and steady. Missing from an older core. */
  load?: number | null
  createdAt: number
  lastUsedAt: number
}

export type HistoryItem = {
  key: string
  title: string
  folder: string
  agent: string | null
  closedAt: number
  outside: boolean
  /** The command that a search found it by, when its name and folder do not match. */
  command?: string | null
}

/** A folder that the user has put into another one, to have both as one. */
export type Join = { path: string; into: string }

/** `joined` is missing from a core older than it, which may still be running. */
export type State = { mainFolder: string | null; pinned: string[]; joined?: Join[]; chats: Chat[]; home: string }

export type CoreEvent =
  | { event: 'chat.updated'; data: { chat: Chat } }
  | { event: 'chat.removed'; data: { chat: number } }
  | { event: 'pinned.updated'; data: { pinned: string[] } }
  | { event: 'joined.updated'; data: { joined: Join[] } }
  | { event: 'history.changed'; data: Record<string, never> }

/** Requests the page may make. `hello` and `core.shutdown` belong to the main process. */
export type Requests = {
  'state.get': [Record<string, never>, State]
  'settings.setMainFolder': [{ path: string }, State]
  'chat.create': [{ folder?: string; cols: number; rows: number }, Chat]
  'folder.open': [{ path: string; cols: number; rows: number }, Chat]
  'chat.attach': [{ chat: number; cols: number; rows: number }, { chat: number }]
  'chat.detach': [{ chat: number }, unknown]
  'chat.seen': [{ chat: number }, unknown]
  'chat.resize': [{ chat: number; cols: number; rows: number }, unknown]
  'chat.rename': [{ chat: number; title: string }, Chat]
  'chat.reorder': [{ chats: number[] }, unknown]
  /** Refused with `busy` while something runs in it, unless forced. */
  'chat.close': [{ chat: number; force?: boolean }, unknown]
  'folder.pin': [{ path: string }, { pinned: string[] }]
  'folder.unpin': [{ path: string }, { pinned: string[] }]
  'folder.reorder': [{ pinned: string[] }, { pinned: string[] }]
  'folder.join': [Join, { joined: Join[] }]
  'folder.split': [{ path: string }, { joined: Join[] }]
  'history.list': [{ folder: string; query?: string; limit?: number }, HistoryItem[]]
  'history.open': [{ key: string; cols: number; rows: number }, Chat]
  'copy.keep': [{ chat: number; mark?: boolean }, Chat]
  'copy.discard': [{ chat: number }, Chat]
}
export type Method = keyof Requests
