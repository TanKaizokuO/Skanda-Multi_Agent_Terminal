/** Everything the user can do, and what the window does with what the core says. */
import type { AppEvent, Connection, Theme } from '../shared/bridge'
import type { Awake, Chat, Join, Method, Quick, Requests, State } from '../shared/protocol'
import { mates, moved, neighbour, partOf, recent, reordered, shownIn } from './groups'
import { cleanPaste, pastedLines, quotePath } from './paste'
import { baseName } from './paths'
import { get, set, type MenuItem } from './store'
import { Terminals } from './terminals'

const app = window.app

let toastTimer = 0
export function toast(message: string): void {
  clearTimeout(toastTimer)
  set({ toast: message })
  toastTimer = window.setTimeout(() => set({ toast: null }), 5000)
}

async function call<M extends Method>(method: M, params: Requests[M][0]): Promise<Requests[M][1] | null> {
  const reply = await app.request(method, params)
  if (reply.ok) return reply.result
  // A lost connection shows itself; a chat that just went needs no words.
  const quiet = reply.code === 'disconnected' || (method.startsWith('chat.') && reply.code === 'not_found')
  if (!quiet) toast(sentence(reply.message))
  return null
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.')

export const terminals = new Terminals(call, (url) => app.openLink(url), paste, (at, count) => {
  const { find } = get()
  if (find && (find.at !== at || find.count !== count)) set({ find: { ...find, at, count } })
}, dropFiles, copyFromProgram)

export const chatById = (id: number | null): Chat | undefined => get().core?.chats.find((c) => c.id === id)

/** Chats the core has removed, so that a late answer cannot bring one back. */
const removed = new Set<number>()

function upsert(chat: Chat): void {
  const core = get().core
  if (!core || removed.has(chat.id)) return
  const at = core.chats.findIndex((c) => c.id === chat.id)
  const chats = at < 0 ? [...core.chats, chat] : core.chats.with(at, chat)
  set({ core: { ...core, chats } })
}

/** Tells the core once the user looks at a chat whose agent has finished. */
function seen(): void {
  const chat = chatById(get().current)
  // An older core does not know this one, which is no reason for a message.
  if (chat?.status === 'finished' && document.hasFocus()) void app.request('chat.seen', { chat: chat.id })
}

/** The chats shown since the connection was made, latest first. */
let shown: number[] = []
export const recentChats = (): Chat[] => {
  const { core } = get()
  return core ? recent(core, shown) : []
}

export function select(id: number | null): void {
  if (id !== null) shown = [id, ...shown.filter((s) => s !== id)]
  if (id !== get().current) set({ current: id, details: false })
  set({ menu: null, dialog: null, find: null })
  terminals.endFind()
  terminals.select(id)
  seen()
  void loadHistory()
}

let asked = 0
/** The folder whose history is shown: the one of the chat on screen. Folders put together have one history. */
export const scope = (core: State, current: number | null): string =>
  shownIn(core, core.chats.find((c) => c.id === current)?.cwd ?? core.mainFolder ?? core.home)

export async function loadHistory(): Promise<void> {
  const { core, current, query } = get()
  if (!core?.mainFolder) return
  const mine = ++asked
  const history = await call('history.list', { folder: scope(core, current), ...(query ? { query } : {}), limit: 200 })
  if (history && mine === asked) set({ history })
}

export function search(query: string): void {
  set({ query })
  void loadHistory()
}

async function loadState(): Promise<void> {
  const core = await call('state.get', {})
  if (!core) return
  set({ core })
  if (core.awake) showAwake(core.awake)
  void loadQuick()
  const known = core.chats.some((c) => c.id === get().current)
  const latest = core.chats.toSorted((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
  select(known ? get().current : (latest?.id ?? null))
}

function connection(next: Connection): void {
  set({ connection: next })
  if (next.state === 'connected') void loadState()
  else {
    // Chat ids start again with the next core, so nothing of these can be kept.
    terminals.clear()
    removed.clear()
    shown = []
    set({ find: null, current: null, dialog: null, menu: null, details: false, renaming: null })
  }
}

function onEvent(event: AppEvent): void {
  const { core, current } = get()
  switch (event.event) {
    case 'chat.updated': {
      const { chat } = event.data
      const before = chatById(chat.id)
      upsert(chat)
      if (chat.id === current) seen()
      if (chat.id === current && before?.cwd !== chat.cwd) void loadHistory()
      break
    }
    case 'chat.removed': {
      const id = event.data.chat
      const gone = chatById(id)
      if (gone && !gone.untouched) closed.push(gone.key)
      removed.add(id)
      shown = shown.filter((s) => s !== id)
      if (!core) break
      const next = current === id ? neighbour(core, id) : current
      set({ core: { ...core, chats: core.chats.filter((c) => c.id !== id) } })
      terminals.remove(id)
      const { dialog, renaming } = get()
      if (dialog && 'chat' in dialog && dialog.chat === id) set({ dialog: null })
      if (renaming?.chat === id) set({ renaming: null })
      if (current === id) select(next)
      break
    }
    case 'pinned.updated':
      if (core) set({ core: { ...core, pinned: event.data.pinned } })
      break
    case 'joined.updated':
      if (core) set({ core: { ...core, joined: event.data.joined } })
      void loadHistory()
      break
    case 'tools.updated':
      if (core) set({ core: { ...core, tools: event.data.tools } })
      break
    case 'history.changed':
      void loadHistory()
      break
    case 'awake.updated':
      showAwake(event.data.awake)
      break
    case 'quick.updated':
      set({ quick: event.data.quick })
      break
    case 'quick.held':
      // Only the window that shows that chat asks.
      if (terminals.activeChat === event.data.chat) askToPaste(event.data.text, event.data.chat)
      break
    case 'app.connection':
      connection(event.data)
      break
    case 'app.confirmClose':
      set({ dialog: { type: 'close' }, menu: null, details: false })
      break
    case 'app.showChat':
      select(event.data.chat)
      break
    case 'app.maximized':
      set({ maximized: event.data.maximized })
      break
  }
}

export async function start(): Promise<void> {
  app.onEvent(onEvent)
  window.addEventListener('focus', seen)
  const hello = await app.ready()
  const chosen = hello.theme
  set({ theme: chosen, maximized: hello.maximized, notifications: hello.notifications, editors: hello.editors })
  terminals.setFontSize(get().fontSize)
  connection(hello.connection)
}

async function show(chat: Chat | null): Promise<void> {
  if (!chat) return
  upsert(chat)
  select(chat.id)
}

export const newChat = async (): Promise<void> => {
  if (get().core?.mainFolder) await show(await call('chat.create', terminals.size()))
}

/** Another chat beside the one on screen, even when that one is still untouched. */
export const newTab = async (folder: string): Promise<void> => show(await call('chat.create', { folder, ...terminals.size() }))

/** The + beside a folder's name: a new chat there, its chats shown. */
export function newIn(folder: string): Promise<void> {
  fold(folder, false)
  return newTab(folder)
}

/** The same for the folder on screen. */
export function newHere(): Promise<void> {
  const { core } = get()
  const chat = chatById(get().current)
  return core && chat ? newIn(shownIn(core, chat.folder)) : newChat()
}

export const openFolder = async (path: string): Promise<void> =>
  show(await call('folder.open', { path, ...terminals.size() }))

/** Goes to the chat last used in a folder; opens one only when it has none. */
export async function goToFolder(path: string): Promise<void> {
  const { core } = get()
  const chat = recentChats().find((c) => c.folder === path || (core && shownIn(core, c.folder) === path))
  if (chat) select(chat.id)
  else await openFolder(path)
}

export const openHistory = async (key: string): Promise<void> =>
  show(await call('history.open', { key, ...terminals.size() }))

/** Asks first when that would stop something. */
export async function closeChat(id: number | null, force = false): Promise<void> {
  if (id === null) return
  const reply = await app.request('chat.close', { chat: id, ...(force ? { force } : {}) })
  if (reply.ok || reply.code === 'disconnected' || reply.code === 'not_found') return
  if (reply.code === 'busy') set({ dialog: { type: 'stop', chat: id }, menu: null, details: false })
  else toast(sentence(reply.message))
}

/** Keys of the chats closed since the window opened, the latest last. */
const closed: string[] = []

/** Brings back the last closed chat, in its folder. */
export async function reopen(): Promise<void> {
  for (let key = closed.pop(); key; key = closed.pop()) {
    const reply = await app.request('history.open', { key, ...terminals.size() })
    if (reply.ok) return show(reply.result)
    // Opened from History meanwhile, or deleted: the one before it, then.
    if (reply.code !== 'not_found') return toast(sentence(reply.message))
  }
  toast('There is no closed chat to bring back.')
}

/** What can be done with a folder, for the right click menus. */
export function folderItems(path: string): MenuItem[] {
  const manager = { darwin: 'Finder', win32: 'File Explorer' }[app.platform as string] ?? 'file manager'
  const open = (editor: string | null) => async () => {
    if (!(await app.openFolder(path, editor))) toast('That folder could not be opened.')
  }
  return [
    { label: 'Copy path', run: () => app.writeClipboard(path) },
    { label: `Open in ${manager}`, run: open(null) },
    ...get().editors.map(({ id, name }) => ({ label: `Open in ${name}`, run: open(id) })),
  ]
}

export function setFontSize(size: number): void {
  const fontSize = Math.max(8, Math.min(32, size))
  set({ fontSize })
  terminals.setFontSize(fontSize)
}

export const setProgramsCopy = (programsCopy: boolean): void => set({ programsCopy })

/** A program in the chat on screen put text on the clipboard. The user is told, as they did not copy it. */
function copyFromProgram(text: string): void {
  if (!get().programsCopy) return
  app.writeClipboard(text)
  toast('A program copied text to the clipboard.')
}

export function setNotifications(on: boolean): void {
  app.setNotifications(on)
  set({ notifications: on })
}

export const openSwitcher = (): void => set({ dialog: { type: 'switcher' }, menu: null, details: false })

export function openFind(): void {
  const { find: open, current } = get()
  if (current !== null) set({ find: { query: open?.query ?? '', at: open?.at ?? 0, count: open?.count ?? 0, asked: (open?.asked ?? 0) + 1 } })
}

/** `by` is 0 while typing, -1 for the match before and 1 for the one after. */
export function find(query: string, by: -1 | 0 | 1): void {
  const state = get().find
  if (state) set({ find: { ...state, query, ...(query ? {} : { at: 0, count: 0 }) } })
  terminals.find(query, by)
}

export function closeFind(): void {
  set({ find: null })
  terminals.endFind()
  terminals.focus()
}

export async function rename(id: number, title: string): Promise<void> {
  set({ renaming: null })
  const chat = chatById(id)
  const next = title.trim()
  if (chat && next && next !== chat.title) {
    const updated = await call('chat.rename', { chat: id, title: next })
    if (updated) upsert(updated)
  }
  terminals.focus()
}

/** Hides or shows a folder's chats in the sidebar. */
export function fold(path: string, on: boolean): void {
  const others = get().folded.filter((p) => p !== path)
  set({ folded: on ? [...others, path] : others })
}

export function togglePin(path: string): void {
  const pinned = get().core?.pinned.includes(path)
  void call(pinned ? 'folder.unpin' : 'folder.pin', { path })
}

/** Puts `path` and all that is in it into `into`, to have them as one. The folders on disk stay as they are. */
export async function joinFolder(path: string, into: string): Promise<void> {
  const reply = await app.request('folder.join', { path, into })
  if (reply.ok) {
    showJoined(reply.result.joined)
    const home = get().core?.home
    const name = baseName(into, home)
    toast(`${baseName(path, home)} is now part of ${name}. Right-click ${name} to take it out.`)
  } else if (reply.code === 'unknown_method') {
    toast('An older Skanda still runs in the background. Restart the computer to combine folders.')
  } else if (reply.code !== 'disconnected') toast(sentence(reply.message))
}

/** For the right click menus of a chat: takes the folder it came with out of the one it is listed under. */
export function splitItems(chat: Chat): MenuItem[] {
  const { core } = get()
  const found = core && partOf(core, chat)
  return found ? [{ label: `Take ${found.part.label} out of ${found.into.label}`, run: () => void splitFolder(found.part.path) }] : []
}

export async function splitFolder(path: string): Promise<void> {
  const reply = await call('folder.split', { path })
  if (reply) showJoined(reply.joined)
}

function showJoined(joined: Join[]): void {
  const { core } = get()
  if (core) set({ core: { ...core, joined } })
}

/** Without `after`, a pin that moves down goes after `to`, and one that moves up before it. */
export function movePin(from: string, to: string, after?: boolean): void {
  const core = get().core
  if (!core) return
  const next = moved(core.pinned, from, to, after)
  if (next === core.pinned) return
  // Shown at once; the core's answer is the same order, or puts it back.
  set({ core: { ...core, pinned: next } })
  void call('folder.reorder', { pinned: next }).then((ok) => void (ok ?? loadState()))
}

/** Moves a tab to where another one of its folder is. */
export function moveChat(from: number, to: number): void {
  const core = get().core
  if (!core || from === to) return
  const tabs = mates(core, from)
  if (!tabs.some((c) => c.id === to)) return
  const next = reordered(tabs, from, to)
  // Shown at once; the core's answer is the same order, or puts it back.
  set({ core: { ...core, chats: core.chats.map((c) => next.find((n) => n.id === c.id) ?? c) } })
  void call('chat.reorder', { chats: next.map((c) => c.id) }).then((ok) => void (ok ?? loadState()))
}

/** The next or previous tab of the folder on screen. */
export function step(by: 1 | -1): void {
  const { core, current } = get()
  if (!core) return
  const all = mates(core, current)
  if (!all.length) return
  const at = all.findIndex((c) => c.id === current)
  select(all[(at + by + all.length) % all.length]!.id)
}

export function toggleSidebar(): void {
  set({ sidebarHidden: !get().sidebarHidden })
  terminals.focus()
}

/** `mark` writes both versions where the folder and the copy disagree. */
export async function keepChanges(id: number, mark = false): Promise<void> {
  set({ details: false, dialog: null })
  const reply = await app.request('copy.keep', { chat: id, ...(mark ? { mark } : {}) })
  if (reply.ok) upsert(reply.result)
  else if (reply.code === 'conflict') return set({ dialog: { type: 'conflict', chat: id, files: reply.message.split('\n') } })
  else if (reply.code !== 'disconnected') toast(sentence(reply.message))
  terminals.focus()
}

export async function discardChanges(id: number): Promise<void> {
  closeOverlays()
  const chat = await call('copy.discard', { chat: id })
  if (chat) upsert(chat)
}

/** The user's word on a group of tools for the agent of a chat. */
export async function permitTools(chat: number, group: string, answer: 'ask' | 'allow' | 'never'): Promise<void> {
  await call('tools.permit', { chat, group, answer })
  if (!get().dialog) terminals.focus()
}

export const switchTools = (group: string, on: boolean): Promise<unknown> => call('tools.switch', { group, on })

export function closeOverlays(): void {
  const { dialog } = get()
  if (dialog?.type === 'close') app.closeAnswer('cancel')
  set({ dialog: null, menu: null, details: false })
  terminals.focus()
}

export function answerClose(answer: 'keep' | 'stop'): void {
  set({ dialog: null })
  app.closeAnswer(answer)
}

export function paste(text: string): void {
  const term = terminals.active
  const chat = terminals.activeChat
  const clean = cleanPaste(text)
  if (!term || chat === null || !clean) return
  if (pastedLines(clean) > 1 && !term.modes.bracketedPasteMode) askToPaste(clean, chat)
  else term.paste(clean)
}

const askToPaste = (text: string, chat: number): void => set({ dialog: { type: 'paste', text, lines: pastedLines(text), chat }, menu: null, details: false })

/** Types the paths of dropped files at the cursor, and runs nothing. */
export function dropFiles(files: File[]): void {
  const quoted = files
    .map((file) => app.filePath(file))
    .filter(Boolean)
    .map((path) => quotePath(path, app.platform))
  if (quoted.includes(null)) return toast('Nothing was typed: a file name has a line break or other characters that are not safe to type.')
  if (!quoted.length) return
  // The space at the end keeps a second drop apart from this one.
  paste(`${quoted.join(' ')} `)
  terminals.focus()
}

export function confirmPaste(text: string, chat: number): void {
  closeOverlays()
  if (terminals.activeChat === chat) terminals.active?.paste(text)
}

export const pasteClipboard = (): void => void app.readClipboard().then(paste)

export function copySelection(): void {
  const text = terminals.selection()
  if (text) app.writeClipboard(text)
}

export async function chooseMainFolder(path?: string): Promise<void> {
  const chosen = path ?? (await app.chooseFolder())
  if (!chosen) return
  const core = await call('settings.setMainFolder', { path: chosen })
  if (core) set({ core })
}

export async function setAwake(mode: Awake['mode']): Promise<void> {
  const reply = await call('settings.setAwake', { mode })
  if (reply) showAwake(reply.awake)
}

/** A computer that cannot be kept awake is spoken of once; Settings goes on showing it. */
let toldAwake = false
function showAwake(awake: Awake): void {
  const { core } = get()
  if (core) set({ core: { ...core, awake } })
  if (!awake.problem || toldAwake) return
  toldAwake = true
  toast(sentence(`Skanda cannot keep the computer awake: ${awake.problem}`))
}

export function setTheme(theme: Theme): void {
  app.setTheme(theme)
  set({ theme })
  if (!get().dialog) terminals.focus()
}

/** The saved entries, all of them or those of a folder. An older core has none, which is no reason for a message. */
export async function savedEntries(folder?: string): Promise<Quick[] | null> {
  const reply = await app.request('quick.list', folder ? { folder } : {})
  return reply.ok ? reply.result : null
}

/** For Settings. Read once the core is there, and kept up by its events. */
const loadQuick = async (): Promise<void> => set({ quick: await savedEntries() })

/** `false` when the core refused it, which has been said. */
export async function saveQuick({ id, folder, ...entry }: Omit<Quick, 'id'> & { id?: number }): Promise<boolean> {
  return (await call('quick.save', { ...entry, ...(id ? { id } : {}), ...(folder ? { folder } : {}) })) !== null
}

export const removeQuick = (id: number): void => void call('quick.remove', { id })

/** Moves an entry one place up or down. */
export function moveQuick(id: number, by: -1 | 1): void {
  const ids = (get().quick ?? []).map((q) => q.id)
  const other = ids[ids.indexOf(id) + by]
  if (other !== undefined) void call('quick.reorder', { ids: moved(ids, id, other) })
}

/** Puts an entry into the chat on screen. The core decides whether Enter follows it. */
export async function runQuick(entry: Quick): Promise<void> {
  const chat = terminals.activeChat
  if (chat === null) return newWithQuick(entry, get().core?.mainFolder ?? null)
  const reply = await app.request('quick.run', { id: entry.id, chat })
  // The program takes no marked pastes: asked about, as a pasted text is.
  if (!reply.ok && reply.code === 'unmarked') return askToPaste(entry.text, chat)
  if (!reply.ok && reply.code !== 'disconnected') toast(sentence(reply.message))
  terminals.focus()
}

/** Puts an entry into a new chat of `folder`, once its shell is ready. */
export async function newWithQuick(entry: Quick, folder: string | null): Promise<void> {
  if (!folder) return
  const reply = await app.request('quick.run', { id: entry.id, folder, ...terminals.size() })
  if (reply.ok) {
    const { core } = get()
    if (core) fold(shownIn(core, reply.result.folder), false)
    return show(reply.result)
  }
  if (reply.code === 'unmarked') toast('This shell would run each line as it arrives. Open a chat there first.')
  else if (reply.code !== 'disconnected') toast(sentence(reply.message))
}

/** The menu of a + button: a new chat, and the entries that can start one there. */
export async function plusMenu(event: React.MouseEvent, folder: string, plain: () => void): Promise<void> {
  event.preventDefault()
  event.stopPropagation()
  // From the keyboard there is no pointer to open it at.
  const box = event.currentTarget.getBoundingClientRect()
  const [x, y] = event.clientX || event.clientY ? [event.clientX, event.clientY] : [box.left, box.bottom]
  const entries = (await savedEntries(folder)) ?? []
  const items = entries.map((entry) => ({ label: entry.name, run: () => void newWithQuick(entry, folder) }))
  set({ details: false, menu: { x, y, items: [{ label: 'New chat', run: plain }, ...items] } })
}
