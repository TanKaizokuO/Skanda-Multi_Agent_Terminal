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
  /** `folder` is the chat's folder in the copy; missing from an older core. */
  copy: null | { folder?: string; filesChanged: number; ready: boolean }
  /** Percent of the whole processor, only while it is heavy and steady. Missing from an older core. */
  load?: number | null
  createdAt: number
  lastUsedAt: number
  /** Started as the Orchestrator. Missing from an older core, as `parent` is. */
  orchestrator?: boolean
  /** For a worker, the `key` of the Orchestrator that started it, which may be closed. */
  parent?: string | null
  /** The account of each agent at its next start here, by `AgentId`; empty is the normal one. Missing from an older core, as the two below are. */
  accounts?: Record<string, string>
  /** The one its agent runs with now. */
  account?: string | null
  /** A limit has stopped its agent. */
  limited?: boolean
  /** How it is shown. Missing from an older core, which means `terminal`. */
  view?: ChatView
}

export type ChatView = 'terminal' | 'talk'

/** The agents that can have several accounts. */
export type AgentId = 'claude' | 'codex'
export type Account = { id: string; agent: AgentId; name: string; folder: string }
/** `chosen` is the account for new chats, empty for the normal one. With `switch` a chat changes by itself after a limit. */
export type Accounts = { list: Account[]; chosen: Record<AgentId, string>; switch: boolean }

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

export type CheckState = 'passed' | 'failed' | 'running' | 'skipped'

/** The pull request on GitHub of the branch checked out in `folder`, and its checks. */
export type Pull = {
  folder: string
  number: number
  title: string
  url: string
  branch: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  review: 'approved' | 'changes_requested' | 'review_required' | null
  checks: { name: string; state: CheckState }[]
}

/** What there is to hand to an agent about failed checks. `text` is null when no log could be had; `notes` say why. */
export type Failures = { number: number; text: string | null; notes: string[] }

/** A folder that the user has put into another one, to have both as one. */
export type Join = { path: string; into: string }

/** A command or prompt saved under a name. Without a `folder` it is for every folder. */
export type Quick = { id: number; name: string; text: string; folder: string | null; run: boolean }

/** When the core keeps the computer from sleeping, and why it could not. */
export type Awake = { mode: 'never' | 'working' | 'always'; problem: string | null }

/** One entry of a folder. */
export type Entry = { name: string; dir: boolean; ignored: boolean }

/** Tools that agents may use: the groups, the chats that wait for the user's word, and the words given. */
export type Tools = {
  /** `problem` says why this computer cannot have the group; an "allow" ends after `minutes`. An older core sends neither. */
  groups: { id: string; name: string; about: string; on: boolean; problem?: string | null; minutes?: number | null }[]
  asks: { chat: number; group: string }[]
  answers: { chat: number; group: string; allow: boolean }[]
  /** The chat whose agent controls the desktop, until when, and the key that stops it in front of any app. */
  control?: { chat: number; until: number; stopKey: string | null } | null
  /** A line for the user's own Sway configuration, for a stop key of their own. */
  stopLine?: string | null
}

/** What an agent did on the desktop. `characters` is how many it typed; what they were is not kept. */
export type Action = { at: number; tool: string; done: boolean; window: string | null; x: number | null; y: number | null; characters: number | null; keys: string | null }

/** A tool that this window has to carry out. */
export type ToolCall = { call: number; chat: number; group: string; tool: string; arguments: unknown }
/** What a tool gives back, as in MCP. `data` is base64. */
export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

/** `joined`, `awake`, `tools` and `accounts` are missing from a core older than them, which may still be running. */
export type State = { mainFolder: string | null; pinned: string[]; joined?: Join[]; chats: Chat[]; home: string; awake?: Awake; tools?: Tools; accounts?: Accounts }

/** One thing in a talk. `n` grows and never changes; text is plain data and can hold anything. */
export type TalkItem = {
  n: number
  /** What the user said, what the agent said or thought, a tool it used, a request to the user, or a line of Skanda. */
  kind: 'user' | 'text' | 'thinking' | 'tool' | 'ask' | 'note'
  text: string
  /** Something in it was too long and has been cut. */
  cut?: boolean
  /** More of the text is still to come. */
  open?: boolean
  /** Of a tool: the first four. Of a request: the others. */
  state?: 'running' | 'done' | 'failed' | 'stopped' | 'waiting' | 'allowed' | 'refused' | 'withdrawn'
  tool?: string
  /** One line about what the tool is to do. */
  about?: string
  /** What the tool is given, as JSON with line breaks. */
  input?: string
  result?: string
  /** The same for a tool and for the request about it. */
  call?: string
  /** Names a request in `talk.answer`. */
  request?: string
  questions?: TalkQuestion[]
  answers?: TalkAnswers
  /** A helper of the agent asks. */
  helper?: boolean
  /** How often the same note came again. */
  again?: number
}
export type TalkQuestion = { question: string; header: string | null; options: { label: string; description: string | null }[]; many: boolean }
/** By the text of the question: a label or free text, or several where `many`. */
export type TalkAnswers = Record<string, string | string[]>
export type TalkState = { state: 'starting' | 'open' | 'ended'; /** Why it has ended, for the user. */ why: string | null }
/** `more`: there are older ones, for `talk.older`. `shortened`: the beginning is not held any more. */
export type TalkPart = { items: TalkItem[]; more: boolean; shortened: boolean }

export type CoreEvent =
  | { event: 'chat.updated'; data: { chat: Chat } }
  | { event: 'chat.removed'; data: { chat: number } }
  | { event: 'pinned.updated'; data: { pinned: string[] } }
  | { event: 'joined.updated'; data: { joined: Join[] } }
  | { event: 'history.changed'; data: Record<string, never> }
  | { event: 'awake.updated'; data: { awake: Awake } }
  | { event: 'tools.updated'; data: { tools: Tools } }
  /** An agent did something on the desktop. `control.actions` has what. */
  | { event: 'control.acted'; data: { chat: number } }
  | { event: 'accounts.updated'; data: { accounts: Accounts } }
  /** A chat goes on with another account after a limit, because the user allows that. */
  | { event: 'account.switched'; data: { chat: number; account: string } }
  | { event: 'tool.call'; data: ToolCall }
  /** These four go only to a window that has sent `talk.attach` for the chat. The first is a new or a changed item. */
  | { event: 'talk.item'; data: { chat: number; item: TalkItem } }
  /** Goes to the end of the text of item `n`. */
  | { event: 'talk.text'; data: { chat: number; n: number; text: string } }
  | { event: 'talk.state'; data: { chat: number } & TalkState }
  /** Takes the place of everything the window has of this talk. */
  | { event: 'talk.reset'; data: { chat: number } & TalkState & TalkPart }
  | { event: 'quick.updated'; data: { quick: Quick[] } }
  /** A new chat did not get its entry: its lines would each have run as they arrived. */
  | { event: 'quick.held'; data: { chat: number; text: string } }

/** Requests the page may make. `hello`, `core.shutdown`, `tools.offer` and `tool.answer` belong to the main process. */
export type Requests = {
  'state.get': [Record<string, never>, State]
  'settings.setMainFolder': [{ path: string }, State]
  'settings.setAwake': [{ mode: Awake['mode'] }, { awake: Awake }]
  'chat.create': [{ folder?: string; cols: number; rows: number }, Chat]
  'folder.open': [{ path: string; cols: number; rows: number }, Chat]
  'chat.attach': [{ chat: number; cols: number; rows: number }, { chat: number }]
  'chat.detach': [{ chat: number }, unknown]
  'chat.seen': [{ chat: number }, unknown]
  'chat.resize': [{ chat: number; cols: number; rows: number }, unknown]
  'chat.rename': [{ chat: number; title: string }, Chat]
  'chat.reorder': [{ chats: number[] }, unknown]
  /** Refused with `busy` while something runs in it or in its workers, unless forced. Without `workers` they go on. */
  'chat.close': [{ chat: number; force?: boolean; workers?: 'stop' }, unknown]
  /** Only for a core that has the tool group `orchestrator`, as the one below. */
  'orchestrator.start': [{ folder: string; cols: number; rows: number }, Chat]
  'workers.stop': [{ chat: number }, unknown]
  'folder.pin': [{ path: string }, { pinned: string[] }]
  'folder.unpin': [{ path: string }, { pinned: string[] }]
  'folder.reorder': [{ pinned: string[] }, { pinned: string[] }]
  'folder.join': [Join, { joined: Join[] }]
  'folder.split': [{ path: string }, { joined: Join[] }]
  'history.list': [{ folder: string; query?: string; limit?: number }, HistoryItem[]]
  'history.open': [{ key: string; cols: number; rows: number }, Chat]
  'copy.keep': [{ chat: number; mark?: boolean }, Chat]
  'copy.discard': [{ chat: number }, Chat]
  /** `ask` refuses what waits now, and asks again the next time. */
  'tools.permit': [{ chat: number; group: string; answer: 'ask' | 'allow' | 'never' }, unknown]
  'tools.switch': [{ group: string; on: boolean }, unknown]
  /** Only for a core that sends `control`, as the one below. The chat is then refused until the user lets it ask again. */
  'control.stop': [Record<string, never>, unknown]
  'control.actions': [{ chat: number }, { actions: Action[] }]
  /** With a folder, only the entries that show there. Unknown to an older core, as the ones below are. */
  'quick.list': [{ folder?: string }, Quick[]]
  /** Adds an entry, or changes the one with `id`. */
  'quick.save': [{ id?: number; name: string; text: string; folder?: string; run: boolean }, Quick]
  'quick.remove': [{ id: number }, unknown]
  'quick.reorder': [{ ids: number[] }, unknown]
  /** Into `chat`, or into a new chat of `folder`. Refused with `unmarked` when lines would each run. */
  'quick.run': [{ id: number; chat: number } | { id: number; folder: string; cols: number; rows: number }, Chat]
  /** Of the chat's folder; null without one. The core asks GitHub at most once a minute, and once more for `stopped`. Unknown to an older core. */
  'pull.get': [{ chat: number; stopped?: boolean }, { pull: Pull | null }]
  'pull.failures': [{ chat: number }, Failures]
  /** Puts the text the user has seen to the agent of the chat, and sends it. */
  'pull.send': [{ chat: number; text: string }, unknown]
  /**
   * Only inside `root`, which an open chat or a pin has to hold. With the `version`
   * they had as `known`, only that comes back when nothing changed.
   */
  'files.list': [{ root: string; path: string; known?: string }, { version: string; entries?: Entry[]; more?: number }]
  'files.read': [
    /** With `offset` and `length`, at most 1 MiB, the bytes there come as base64 `data` with the `size` of the whole; else the `text`. */
    { root: string; path: string; known?: string; offset?: number; length?: number },
    { version: string; text?: string; size?: number; data?: string },
  ]
  /** The real place of a file, with every link followed. */
  'files.where': [{ root: string; path: string }, { path: string }]
  /** Refused with `changed` when the file is no longer at `version`; null expects none there. */
  'files.write': [{ root: string; path: string; text: string; version: string | null }, { version: string }]
  /** Only for a core that sends `accounts`, as the ones below. */
  'account.add': [{ agent: AgentId; name: string }, Account]
  'account.rename': [{ id: string; name: string }, unknown]
  /** Takes it off the list. Its folder stays. */
  'account.remove': [{ id: string }, unknown]
  'account.choose': [{ agent: AgentId; account: string }, unknown]
  'account.switch': [{ on: boolean }, unknown]
  /** A new chat that starts the agent with this account, to sign in there. */
  'account.open': [{ id: string; cols: number; rows: number }, Chat]
  /** For the next start, or with `resume` at once. `ended` is false where the user has to leave the agent first. */
  'chat.setAccount': [{ chat: number; agent: AgentId; account: string; resume?: boolean }, { chat: Chat; ended: boolean }]
  /** Goes on with the same conversation in the other view. `talk` for a talk that has ended starts it again. */
  'chat.setView': [{ chat: number; view: ChatView }, Chat]
  'talk.attach': [{ chat: number }, TalkState & TalkPart]
  'talk.detach': [{ chat: number }, unknown]
  'talk.older': [{ chat: number; before: number }, TalkPart]
  'talk.send': [{ chat: number; text: string }, unknown]
  'talk.answer': [{ chat: number; request: string; allow: boolean; words?: string; answers?: TalkAnswers }, unknown]
  'talk.interrupt': [{ chat: number }, unknown]
}
export type Method = keyof Requests
