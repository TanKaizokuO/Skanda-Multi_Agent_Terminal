/** Everything the user can do, and what the window does with what the core says. */
import type { AppEvent, Connection, PageAction, Theme } from '../shared/bridge'
import type { Action, AgentId, Awake, Chat, ChatView, HistoryItem, Join, Method, Quick, Requests, State } from '../shared/protocol'
import { mates, moved, neighbour, partOf, recent, reordered, shownIn } from './groups'
import { alone, boxes, boxOf, browserPane, chatPane, close, filePane, has, kept, living, MOST, nudge, panes, put, resize, same, split, toward, type Layout, type Pane, type Side } from './layout'
import { cleanPaste, pastedLines, quotePath } from './paste'
import { baseName } from './paths'
import { get, set, type MenuItem } from './store'
import { draftOf, goTo, heard, holds, leave, leaveAll, matches, nextMatch, setDraft, talkOf } from './talks'
import type { Palette } from './theme'
import { freeName, IMPORTED_MAX, parseTheme, ThemeError, type Choice } from './themes'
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

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.')

export const terminals = new Terminals(call, (url) => app.openLink(url), (text) => paste(text), (at, count) => {
  const { find } = get()
  if (find && (find.at !== at || find.count !== count)) set({ find: { ...find, at, count } })
}, dropFiles, copyFromProgram, entered)
// The keyboard of a file, a web page or a conversation stays with it, also after a menu or a dialog.
terminals.elsewhere = () => focusFile() || focusPage() || focusTalk()

export const chatById = (id: number | null): Chat | undefined => get().core?.chats.find((c) => c.id === id)

const paneOf = (id: number | null): Pane | null => {
  const chat = chatById(id)
  return chat ? chatPane(chat.key) : null
}
export const chatIn = (pane: Pane): Chat | undefined => (pane.type === 'chat' ? get().core?.chats.find((c) => c.key === pane.chat) : undefined)

/** The pane of the chat that a layout stands for: that with the keyboard, else the current one beside a file. */
function chatSpot({ tree, at }: Layout): Pane {
  if (at.type === 'chat') return at
  const chats = panes(tree).filter((p) => p.type === 'chat')
  return chats.find((p) => chatIn(p)?.id === get().current) ?? chats[0] ?? at
}
const chatOf = (layout: Layout): Chat | undefined => chatIn(chatSpot(layout))

/** What is on screen; one pane when its chat is in no layout. */
export function onScreen(): Layout | null {
  const pane = paneOf(get().current)
  return pane && (get().layouts.find((l) => has(l, pane)) ?? alone(pane))
}

export const isSplit = (): boolean => panes(onScreen()?.tree ?? chatPane('')).length > 1

/** The layout of a folder: the one on screen when it is of that folder, else a remembered one. */
function layoutOf(folder: string): Layout | null {
  const { core, layouts } = get()
  const isOf = (l: Layout) => {
    const chat = chatOf(l)
    return !!core && !!chat && shownIn(core, chat.folder) === folder
  }
  return [onScreen(), ...layouts].find((l) => l !== null && isOf(l)) ?? null
}

/** The size for a chat that is about to be opened in a folder. */
function sizeIn(folder: string) {
  const { core } = get()
  const layout = core && layoutOf(shownIn(core, folder))
  return terminals.size(layout ? boxOf(layout.tree, chatSpot(layout)) : undefined)
}

const places = (layout: Layout) =>
  boxes(layout.tree).flatMap(({ pane, box }) => {
    const chat = chatIn(pane)
    return chat && !isTalk(chat) ? [{ chat: chat.id, box }] : []
  })

/** Shown as a conversation, so that no terminal belongs on screen for it. */
export const isTalk = (chat: Chat | undefined): boolean => chat?.view === 'talk'

/** Puts the terminals of what is on screen in their places. */
function showTerminals(): void {
  const { current } = get()
  const layout = onScreen()
  terminals.show(layout ? places(layout) : [], isTalk(chatById(current)) ? null : current)
}

/** Chats the core has removed, so that a late answer cannot bring one back. */
const removed = new Set<number>()

function upsert(chat: Chat): void {
  const core = get().core
  if (!core || removed.has(chat.id)) return
  const at = core.chats.findIndex((c) => c.id === chat.id)
  const chats = at < 0 ? [...core.chats, chat] : core.chats.with(at, chat)
  set({ core: { ...core, chats } })
  if (at < 0 || isTalk(core.chats[at]) === isTalk(chat)) return
  if (!isTalk(chat)) leave(chat.id)
  if (chat.id === get().current && get().find) set({ find: null })
  if (onScreen() && has(onScreen()!, chatPane(chat.key))) showTerminals()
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

/** Goes to a chat: to its pane when it has one, else it takes the pane with the keyboard in its folder. */
export function select(id: number | null): void {
  const { core, layouts } = get()
  const chat = chatById(id)
  if (core && chat) {
    const pane = chatPane(chat.key)
    const own = layouts.find((l) => has(l, pane))
    const into = own ?? layoutOf(shownIn(core, chat.folder))
    if (into && panes(into.tree).length > 1 && !same(into.at, pane)) {
      set({ layouts: kept(layouts, into, own ? { ...own, at: pane } : put(into, chatSpot(into), pane)) })
    }
  }
  go(id)
}

/** Puts a chat on screen, in the layout it has by now. */
function go(id: number | null): void {
  const { current: before, find: searched } = get()
  if (searched && before !== null) goTo(before, null)
  if (id !== null) shown = [id, ...shown.filter((s) => s !== id)]
  if (id !== before) set({ current: id, details: false })
  set({ menu: null, dialog: null, find: null })
  terminals.endFind()
  settle()
  showTerminals()
  seen()
  void loadHistory()
}

/** The chat to show when only the folder matters: the one last shown there, so that its panes come back as they were. */
function landing(chat: Chat): number {
  const { core } = get()
  const layout = core && layoutOf(shownIn(core, chat.folder))
  return layout && panes(layout.tree).length > 1 ? (chatOf(layout)?.id ?? chat.id) : chat.id
}

const full = () => toast(`There is room for ${MOST} panes.`)

/** Another chat in a pane of its own, beside that of `id`. */
export async function splitPane(side: 'right' | 'down', id = get().current): Promise<void> {
  const { core } = get()
  const chat = chatById(id)
  const layout = onScreen()
  if (!core || !chat || !layout) return
  const to = chatPane(chat.key)
  const next = split(layout, to, side, chatPane(''))
  if (!next) return full()
  const folder = shownIn(core, chat.folder)
  fold(folder, false)
  const added = await call('chat.create', { folder, ...terminals.size(boxOf(next.tree, next.at)) })
  if (!added) return
  upsert(added)
  showBeside(added.id, to, side)
}

/** Shows a chat beside another pane, or with no side in its place. */
export function showBeside(id: number, to: Pane, side: Side | null): void {
  const layout = onScreen()
  const pane = paneOf(id)
  if (!layout || !pane) return
  if (!side && to.type !== 'chat' && !has(layout, pane)) side = 'right'
  const next = same(pane, to) || !has(layout, to) ? null : side ? split(layout, to, side, pane) : put(layout, to, pane)
  if (!next) {
    if (side && !same(pane, to) && panes(layout.tree).length >= MOST) full()
    return select(id)
  }
  set({ layouts: kept(get().layouts, layout, next) })
  go(id)
}

/** Takes a pane off the screen. Its chat stays open, as a tab; edits of a file are asked about. */
export function closePane(pane = onScreen()?.at): void {
  const layout = onScreen()
  const next = layout && pane && close(layout, pane)
  const chat = next && chatOf(next)
  if (!layout || !chat) return
  if (pane.type === 'file' && get().files[pane.path]?.dirty) return set({ dialog: { type: 'unsaved', path: pane.path }, menu: null, details: false })
  set({ layouts: kept(get().layouts, layout, next) })
  go(chat.id)
}

/** The keyboard goes to a pane that is on screen. */
export function keyboardTo(pane: Pane): void {
  const chat = chatIn(pane)
  if (chat) return select(chat.id)
  giveKeyboard(pane)
  terminals.focus()
}

/** Marks a pane as the one with the keyboard. The current chat stays, and with it the tabs and the path. */
export function giveKeyboard(pane: Pane): void {
  const layout = onScreen()
  if (!layout || same(layout.at, pane) || !has(layout, pane)) return
  set({ layouts: get().layouts.map((l) => (l === layout ? { ...l, at: pane } : l)) })
}

/**
 * A terminal or a conversation got the keyboard. With `again` it had it last of all terminals: then no other chat is chosen, as that
 * also happens while the app moves to another one.
 */
export function entered(id: number, again?: boolean): void {
  const chat = chatById(id)
  if (id !== get().current) {
    if (!again) select(id)
  } else if (chat) giveKeyboard(chatPane(chat.key))
}

export function nextPane(): void {
  const layout = onScreen()
  if (!layout) return
  const all = panes(layout.tree)
  const at = all.findIndex((p) => same(p, layout.at))
  keyboardTo(all[(at + 1) % all.length]!)
}

/** The keyboard goes to the pane at that side, if there is one. */
export function goToward(side: Side): void {
  const layout = onScreen()
  const pane = layout && toward(layout, side)
  if (pane) keyboardTo(pane)
}

function reshape(change: (layout: Layout) => Layout): void {
  const layout = onScreen()
  if (!layout) return
  const next = change(layout)
  set({ layouts: get().layouts.map((l) => (l === layout ? next : l)) })
  terminals.place(places(next))
}

export const resizePanes = (path: string, share: number): void => reshape((l) => resize(l, path, share))
/** Moves the nearest edge of the pane with the keyboard. */
export const nudgePane = (side: Side): void => reshape((l) => nudge(l, side))

/** What a right click offers for the panes, on a tab or on the name of a pane. */
export function paneItems(chat: Chat): MenuItem[] {
  const layout = onScreen()
  const pane = chatPane(chat.key)
  if (!layout) return []
  if (!has(layout, pane)) {
    return [
      { label: 'Show at the right', run: () => showBeside(chat.id, layout.at, 'right') },
      { label: 'Show below', run: () => showBeside(chat.id, layout.at, 'down') },
    ]
  }
  return [
    { label: 'Split right', run: () => void splitPane('right', chat.id) },
    { label: 'Split down', run: () => void splitPane('down', chat.id) },
    ...(panes(layout.tree).filter((p) => p.type === 'chat').length > 1 ? [{ label: 'Close pane', run: () => closePane(pane) }] : []),
  ]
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

const keys = (core: State) => new Set(core.chats.map((c) => c.key))

async function loadState(): Promise<void> {
  const core = await call('state.get', {})
  if (!core) return
  set({ core, layouts: living(get().layouts, keys(core)) })
  if (core.awake) showAwake(core.awake)
  void loadQuick()
  const known = core.chats.some((c) => c.id === get().current)
  const latest = core.chats.toSorted((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
  select(known ? get().current : latest ? landing(latest) : null)
}

function connection(next: Connection): void {
  set({ connection: next })
  if (next.state === 'connected') void loadState()
  else {
    leaving = false
    // Chat ids start again with the next core, so nothing of these can be kept.
    terminals.clear()
    leaveAll()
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
      if (gone && !gone.untouched) closed.push(gone)
      removed.add(id)
      shown = shown.filter((s) => s !== id)
      if (!core) break
      const near = chatById(neighbour(core, id))
      const before = onScreen()
      const rest = gone && before && has(before, chatPane(gone.key)) ? close(before, chatPane(gone.key)) : null
      const left = { ...core, chats: core.chats.filter((c) => c.id !== id) }
      // When the core is told to stop, its chats go too, and its next start brings them back to their panes.
      set({ core: left, ...(leaving ? {} : { layouts: living(get().layouts, keys(left)) }) })
      terminals.remove(id)
      leave(id)
      const { dialog, renaming } = get()
      if (dialog && 'chat' in dialog && dialog.chat === id) set({ dialog: null })
      if (renaming?.chat === id) set({ renaming: null })
      if (leaving) break
      const beside = rest && chatOf(rest)
      if (current !== id) {
        if (rest) terminals.place(places(rest))
        settle()
      } else if (beside) go(beside.id)
      else select(near ? landing(near) : null)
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
    case 'talk.item':
    case 'talk.text':
    case 'talk.state':
    case 'talk.reset':
      heard(event)
      break
    case 'control.acted':
      set({ acted: get().acted + 1 })
      break
    case 'accounts.updated':
      if (core) set({ core: { ...core, accounts: event.data.accounts } })
      break
    case 'account.switched': {
      const title = chatById(event.data.chat)?.title ?? 'A chat'
      toast(`${title} hit a usage limit. It goes on with ${accountName(event.data.account)}.`)
      break
    }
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
      set({ dialog: event.data.unsaved ? { type: 'unsaved', path: null } : { type: 'close' }, menu: null, details: false })
      break
    case 'app.showChat':
      select(event.data.chat)
      break
    case 'app.maximized':
      set({ maximized: event.data.maximized })
      break
    case 'app.picked':
      picked(event.data.page, event.data.text)
      break
    case 'app.openPage':
      showPage(event.data.page, event.data.chat)
      break
    case 'app.page':
      // One whose pane has just been closed may still have something to say.
      if (get().layouts.some((l) => has(l, browserPane(event.data.page)))) set({ pages: { ...get().pages, [event.data.page]: event.data } })
      break
    case 'app.pageFocus':
      ;(document.activeElement as HTMLElement | null)?.blur()
      giveKeyboard(browserPane(event.data.page))
      break
    case 'app.key':
      keysSeen = event.data.count
      document.body.dispatchEvent(new KeyboardEvent('keydown', { ...event.data, bubbles: true, cancelable: true }))
      requestAnimationFrame(backToPage)
      break
    case 'app.frameKey':
      // From the frame of an HTML file, as if the frame itself had been the one to hear it.
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { ...event.data, bubbles: true, cancelable: true }))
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
  terminals.setFont(get().font)
  terminals.setPalettes(get().palettes, get().themes)
  connection(hello.connection)
}

async function show(chat: Chat | null): Promise<void> {
  if (!chat) return
  upsert(chat)
  select(chat.id)
}

export const newChat = async (): Promise<void> => {
  const folder = get().core?.mainFolder
  if (folder) await show(await call('chat.create', sizeIn(folder)))
}

/** Another chat beside the one on screen, even when that one is still untouched. */
export const newTab = async (folder: string): Promise<void> => show(await call('chat.create', { folder, ...sizeIn(folder) }))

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

/** Starts an agent that splits a task between workers, in the folder on screen. */
export async function startOrchestrator(): Promise<void> {
  const { core } = get()
  const chat = chatById(get().current)
  const folder = core && (chat ? shownIn(core, chat.folder) : core.mainFolder)
  if (!folder) return
  const lead = await call('orchestrator.start', { folder, ...sizeIn(folder) })
  if (lead) fold(folder, false)
  await show(lead)
}

export const stopWorkers = (chat: number): void => void call('workers.stop', { chat })

export const openFolder = async (path: string): Promise<void> =>
  show(await call('folder.open', { path, ...sizeIn(path) }))

/** Goes to the chat last used in a folder; opens one only when it has none. */
export async function goToFolder(path: string): Promise<void> {
  const { core } = get()
  const chat = recentChats().find((c) => c.folder === path || (core && shownIn(core, c.folder) === path))
  if (chat) select(landing(chat))
  else await openFolder(path)
}

export const openHistory = async ({ key, folder }: Pick<HistoryItem, 'key' | 'folder'>): Promise<void> =>
  show(await call('history.open', { key, ...sizeIn(folder) }))

/** Asks first when that would stop something. The workers of an Orchestrator go on, unless they are to stop too. */
export async function closeChat(id: number | null, force = false, workers?: 'stop'): Promise<void> {
  if (id === null) return
  const reply = await app.request('chat.close', { chat: id, ...(force ? { force } : {}), ...(workers ? { workers } : {}) })
  if (reply.ok || reply.code === 'disconnected' || reply.code === 'not_found') return
  if (reply.code === 'busy') set({ dialog: { type: 'stop', chat: id }, menu: null, details: false })
  else toast(sentence(reply.message))
}

/** The chats closed since the window opened, the latest last. */
const closed: Chat[] = []

/** Brings back the last closed chat, in its folder. */
export async function reopen(): Promise<void> {
  for (let chat = closed.pop(); chat; chat = closed.pop()) {
    const reply = await app.request('history.open', { key: chat.key, ...sizeIn(chat.folder) })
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

export function setFont(font: string): void {
  set({ font: font.trim() })
  terminals.setFont(get().font)
}

function applyPalettes(palettes: Choice, themes: Palette[]): void {
  set({ palettes, themes })
  terminals.setPalettes(palettes, themes)
}

const side = (dark: boolean) => (dark ? 'dark' : 'light')

/** The palette for light or for dark terminals; without a name the app's own colours. */
export function choosePalette(dark: boolean, name: string | undefined): void {
  applyPalettes({ ...get().palettes, [side(dark)]: name }, get().themes)
}

/** Reads a theme file the user picks, keeps it and chooses it. Says what happened, or '' when nothing did. */
export async function importTheme(): Promise<{ ok: boolean; message: string }> {
  const picked = await app.importTheme()
  if (!picked) return { ok: true, message: '' }
  const no = (why: string) => ({ ok: false, message: `${picked.name} was not imported. ${why}` })
  if ('error' in picked) return no(picked.error)
  let read: Palette
  try {
    read = parseTheme(picked.text, picked.name)
  } catch (error) {
    if (error instanceof ThemeError) return no(error.message)
    throw error
  }
  const { themes } = get()
  if (themes.length >= IMPORTED_MAX) return no(`${IMPORTED_MAX} imported themes are the most. Remove one first.`)
  const theme = { ...read, name: freeName(read.name, themes) }
  applyPalettes({ ...get().palettes, [side(theme.dark)]: theme.name }, [...themes, theme])
  return { ok: true, message: `${theme.name} is now the ${side(theme.dark)} terminal colours.` }
}

export function removeTheme(name: string): void {
  const { palettes, themes } = get()
  const kept = (chosen: string | undefined) => (chosen === name ? undefined : chosen)
  applyPalettes({ light: kept(palettes.light), dark: kept(palettes.dark) }, themes.filter((t) => t.name !== name))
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
  // A file has its own search.
  const at = onScreen()?.at
  if (at?.type === 'file') {
    if (get().files[at.path]?.formatted) toggleFormatted(at.path)
    // After the editor is back on screen.
    return void documents().then((d) => requestAnimationFrame(() => d.find(at.path)))
  }
  if (current !== null) set({ find: { query: open?.query ?? '', at: open?.at ?? 0, count: open?.count ?? 0, asked: (open?.asked ?? 0) + 1 } })
}

/** `by` is 0 while typing, -1 for the match before and 1 for the one after. */
export function find(query: string, by: -1 | 0 | 1): void {
  const { find: state, current } = get()
  if (current !== null && isTalk(chatById(current))) {
    const { items, found } = talkOf(current)
    const all = matches(items, query)
    const n = nextMatch(all, found?.n ?? null, by)
    goTo(current, n)
    if (state) set({ find: { ...state, query, at: n === null ? 0 : all.indexOf(n) + 1, count: all.length } })
    return
  }
  if (state) set({ find: { ...state, query, ...(query ? {} : { at: 0, count: 0 }) } })
  terminals.find(query, by)
}

export function closeFind(): void {
  const { current } = get()
  set({ find: null })
  if (current !== null) goTo(current, null)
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

/** What the agent of a chat did on the desktop, the latest first. */
export const actionsOf = async (chat: number): Promise<Action[] | undefined> => (await call('control.actions', { chat }))?.actions.toReversed()

export function copyText(text: string): void {
  app.writeClipboard(text)
  toast('Copied')
}

/** Ends the control of the desktop at once. */
export async function stopControl(): Promise<void> {
  if (await call('control.stop', {})) toast('Stopped. The agent is refused until you press Ask again in Settings.')
}

/** The line in the menu of a chat about what its agent did on the desktop, where agents may use that. */
export const actionItems = (chat: Chat): MenuItem[] =>
  get().core?.tools?.groups.some((g) => g.id === 'computer' && g.on) ? [{ label: 'Desktop actions…', run: () => set({ dialog: { type: 'actions', chat: chat.id } }) }] : []

/** The name of an account; one that was taken off the list has none any more. */
export const accountName = (id: string): string =>
  id === '' ? 'your normal account' : (get().core?.accounts?.list.find((a) => a.id === id)?.name ?? 'a removed account')

/** Adds an account and opens a chat where its agent asks to sign in. */
export async function addAccount(agent: AgentId, name: string): Promise<void> {
  const account = await call('account.add', { agent, name })
  if (account) await signIn(account.id)
}

export async function signIn(id: string): Promise<void> {
  const chat = await call('account.open', { id, ...sizeIn(get().core?.mainFolder ?? '') })
  if (chat) closeOverlays()
  await show(chat)
}

export const renameAccount = async (id: string, name: string): Promise<boolean> => !!(await call('account.rename', { id, name }))

export const removeAccount = (id: string): void => void call('account.remove', { id })

export const chooseAccount = (agent: AgentId, account: string): void => void call('account.choose', { agent, account })

export const switchAccounts = (on: boolean): void => void call('account.switch', { on })

/** The account of an agent in one chat: from its next start, or with `resume` at once and with the same conversation. */
export async function setAccount(chat: number, agent: AgentId, account: string, resume?: boolean): Promise<void> {
  const reply = await call('chat.setAccount', { chat, agent, account, ...(resume && { resume }) })
  if (!reply) return
  upsert(reply.chat)
  closeOverlays()
  if (!reply.ended) toast(`Leave Claude Code with /exit. Its conversation then goes on with ${accountName(account)}.`)
}

/** The account line in the menu of a chat, once there are accounts. */
export const accountItems = (chat: Chat): MenuItem[] =>
  get().core?.accounts?.list.length ? [{ label: 'Account…', run: () => set({ dialog: { type: 'account', chat: chat.id } }) }] : []

export function closeOverlays(): void {
  const { dialog } = get()
  if (dialog?.type === 'close' || (dialog?.type === 'unsaved' && dialog.path === null)) app.closeAnswer('cancel')
  set({ dialog: null, menu: null, details: false })
  terminals.focus()
}

/** The core was told to stop: the chats it now puts away are not closed by the user. */
let leaving = false

export function answerClose(answer: 'keep' | 'stop'): void {
  leaving = answer === 'stop'
  set({ dialog: null })
  app.closeAnswer(answer)
}

/** Into the terminal with the keyboard, or the message field of a conversation, unless a chat is named. */
export function paste(text: string, chat = isTalk(chatById(get().current)) ? get().current : terminals.activeChat): void {
  if (chat !== null && isTalk(chatById(chat))) return write(chat, text)
  const term = chat === null ? null : terminals.terminal(chat)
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
  if (isTalk(chatById(chat))) write(chat, text)
  else if (terminals.activeChat === chat) terminals.active?.paste(text)
}

export const pasteClipboard = (): void => void app.readClipboard().then((text) => paste(text))

export function copySelection(): void {
  const text = isTalk(chatById(get().current)) ? selected() : terminals.selection()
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
  const chat = get().current
  if (chat === null) return newWithQuick(entry, get().core?.mainFolder ?? null)
  const reply = await app.request('quick.run', { id: entry.id, chat })
  // One that is not to run at once: the message field is in this window.
  if (!reply.ok && reply.code === 'talk') return write(chat, entry.text)
  // The program takes no marked pastes: asked about, as a pasted text is.
  if (!reply.ok && reply.code === 'unmarked') return askToPaste(entry.text, chat)
  if (!reply.ok && reply.code !== 'disconnected') toast(talkTrouble(chat, reply))
  terminals.focus()
}

/** Puts an entry into a new chat of `folder`, once its shell is ready. */
export async function newWithQuick(entry: Quick, folder: string | null): Promise<void> {
  if (!folder) return
  const reply = await app.request('quick.run', { id: entry.id, folder, ...sizeIn(folder) })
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

// Files. Their text is with the editor, which is loaded when a file is first used.

const documents = () => import('./documents')

/** The folder whose files are listed: that of the chat, or the chat's place in its separate copy. */
export const filesRoot = (chat: Chat): string => chat.copy?.folder ?? chat.folder

/** Opens the list and goes to it; from inside the list, closes it. */
export function toggleFiles(): void {
  const list = document.getElementById('files')
  // A list that is new takes the keyboard by itself.
  if (!list) return set({ filesOpen: true, menu: null })
  if (list.contains(document.activeElement)) closeFiles()
  else (list.querySelector<HTMLElement>('[tabindex="0"]') ?? list).focus()
}

export function closeFiles(): void {
  set({ filesOpen: false })
  terminals.focus()
}

/**
 * Shows a file beside the chat: in the pane of a file that is saved, else in a new
 * one. A file with edits keeps its pane.
 */
export function openFile(root: string, path: string): void {
  const chat = chatById(get().current)
  const layout = onScreen()
  if (!chat || !layout) return
  const pane = filePane(root, path)
  const open = panes(layout.tree).filter((p) => p.type === 'file')
  const spare = has(layout, pane) ? pane : open.find((p) => !get().files[p.path]?.dirty)
  const next = spare ? put(layout, spare, pane) : split(layout, open[0] ?? chatPane(chat.key), open.length ? 'down' : 'right', pane)
  if (!next) return full()
  set({ layouts: kept(get().layouts, layout, next) })
  go(chat.id)
}

/**
 * After the panes changed: a file that no pane shows is let go when it is saved. One
 * with edits, whose chat was closed or moved, comes back beside the current chat.
 */
function settle(): void {
  const { files, layouts, pages } = get()
  const gone = Object.keys(pages).filter((id) => !layouts.some((l) => has(l, browserPane(id))))
  for (const id of gone) app.page(id, { do: 'close' })
  if (gone.length) set({ pages: Object.fromEntries(Object.entries(pages).filter(([id]) => !gone.includes(id))) })
  const shown = new Set(layouts.flatMap((l) => panes(l.tree)).flatMap((p) => (p.type === 'file' ? [p.path] : [])))
  for (const [path, file] of Object.entries(files)) {
    if (shown.has(path)) continue
    if (!file.dirty) {
      void documents().then((d) => d.forget(path))
      continue
    }
    const chat = chatById(get().current)
    const layout = onScreen()
    const next = chat && layout && split(layout, chatPane(chat.key), 'right', filePane(file.root, path))
    if (next) set({ layouts: kept(get().layouts, layout, { ...next, at: layout.at }) })
  }
}

/** The keyboard goes back to the file in the pane that has it; false when a terminal has it. */
function focusFile(): boolean {
  const at = onScreen()?.at
  if (at?.type !== 'file') return false
  const pane = document.querySelector(`.pane[data-file="${CSS.escape(at.path)}"]`)
  // The first of these that is there: one list for the selector would find the outermost instead.
  ;['.rendered', '.viewer', '.cm-content', '.filebody'].map((s) => pane?.querySelector<HTMLElement>(s)).find(Boolean)?.focus()
  return true
}

export function toggleFormatted(path: string): void {
  const file = get().files[path]
  if (file) set({ files: { ...get().files, [path]: { ...file, formatted: !file.formatted } } })
}

/** What the user says about the edits that a closing pane, or the closing window, would lose. */
export async function answerUnsaved(answer: 'save' | 'discard'): Promise<void> {
  const { dialog, files } = get()
  if (dialog?.type !== 'unsaved') return
  const editor = await documents()
  set({ dialog: null })
  const { path } = dialog
  if (path === null) {
    // The window goes on to close; it may still ask about agents at work.
    if (answer === 'discard') return app.closeAnswer('discard')
    const unsaved = Object.keys(files).filter((p) => files[p]!.dirty)
    const done = await Promise.all(unsaved.map((p) => editor.save(p)))
    if (done.every(Boolean)) return app.window('close')
    app.closeAnswer('cancel')
    return toast('Not everything was saved, so the window stays open.')
  }
  const pane = onScreen() && panes(onScreen()!.tree).find((p) => p.type === 'file' && p.path === path)
  if (answer === 'discard') editor.forget(path)
  else if (!(await editor.save(path))) return terminals.focus()
  if (pane) closePane(pane)
}


// Web pages. They live in the main process; here are their panes.

export const pageDo = (page: string, action: PageAction): void => app.page(page, action)
export const pagePicture = (page: string): Promise<Uint8Array | null> => app.pagePicture(page)

const addressLine = (page: string) => document.querySelector<HTMLInputElement>(`.pane[data-page="${page}"] .address input`)

/** Goes to the address line of the user's web page, or makes a pane for one. A page that an agent uses is left alone. */
export function goToWeb(): void {
  const chat = chatById(get().current)
  const layout = onScreen()
  if (!chat || !layout) return
  const own = (p: Pane) => p.type === 'browser' && !get().pages[p.page]?.chat
  const open = layout.at.type === 'browser' ? layout.at : panes(layout.tree).find(own)
  if (open?.type === 'browser') {
    giveKeyboard(open)
    const line = addressLine(open.page)
    line?.focus()
    return line?.select()
  }
  const next = split(layout, chatPane(chat.key), 'right', browserPane(crypto.randomUUID()))
  if (!next) return full()
  set({ layouts: kept(get().layouts, layout, next) })
  go(chat.id)
}

/** The key: for the web page with the keyboard, or else the first one on screen. */
export function pickElement(): void {
  const { pages } = get()
  const layout = onScreen()
  const open = layout && [layout.at, ...panes(layout.tree)].find((p) => p.type === 'browser' && pages[p.page] && !pages[p.page]!.blank)
  if (open?.type === 'browser') pageDo(open.page, { do: 'pick', on: !pages[open.page]!.picking })
}

export function stopPicking(): void {
  for (const page of Object.values(get().pages)) if (page.picking) pageDo(page.page, { do: 'pick', on: false })
}

/** A picked element goes to the agent beside the page. With several, the user says to which. */
function picked(page: string, text: string): void {
  const layout = onScreen()
  const agents = (layout ? panes(layout.tree) : []).map(chatIn).filter((c) => c?.agent && c.status !== 'exited') as Chat[]
  if (!agents.length) return toast('No agent runs beside this page. Start one in the chat, then pick the element again.')
  if (agents.length === 1) return hold(agents[0]!.id, text)
  const { left, bottom } = document.querySelector(`.pane[data-page="${page}"] .address`)!.getBoundingClientRect()
  set({ details: false, menu: { x: left, y: bottom, items: agents.map((c) => ({ label: `Put it into ${c.title}`, run: () => hold(c.id, text) })) } })
}

/** Pastes a text into the message of an agent, which the user then sends. */
function hold(id: number, text: string): void {
  const chat = chatById(id)
  // A shell would run what the page says, and a question in a terminal would take it for its answer.
  if (!chat?.agent || chat.status === 'exited') return toast('The agent in that chat has ended. Nothing was put there.')
  if (chat.status === 'needs_you' && !isTalk(chat)) return toast(`Answer what the agent in ${chat.title} asks first, then pick the element again.`)
  select(id)
  // By its name: the terminal becomes the active one only a moment later.
  paste(text, id)
}

/** An agent opens a web page: its pane goes beside its chat, and the keyboard stays where it is. */
function showPage(page: string, key: string): void {
  const { core, layouts } = get()
  const spot = chatPane(key)
  const before = onScreen()
  const layout = core?.chats.some((c) => c.key === key) ? (before && has(before, spot) ? before : (layouts.find((l) => has(l, spot)) ?? alone(spot))) : null
  const next = layout && split(layout, spot, 'right', browserPane(page))
  if (!next) return app.page(page, { do: 'full' })
  const [changed, ...others] = kept(layouts, layout, { ...next, at: layout.at })
  // The first one of a folder is the one shown there, which an agent does not decide.
  set({ layouts: layout === before ? [changed!, ...others] : [...others, changed!] })
  if (layout === before) terminals.place(places(next))
}

/** The last key that a web page passed on, as the main process counts them. */
let keysSeen = 0

/** The keyboard goes to the web page in the pane that has it, or to its address line while there is none. */
function focusPage(): boolean {
  const at = onScreen()?.at
  if (at?.type !== 'browser') return false
  const state = get().pages[at.page]
  if (!state || state.blank) addressLine(at.page)?.focus()
  else {
    ;(document.activeElement as HTMLElement | null)?.blur()
    app.page(at.page, { do: 'focus', after: keysSeen })
  }
  return true
}

/** After something of the app had the keyboard and left it to nobody. */
export function backToPage(): void {
  const { dialog, menu, details } = get()
  const at = onScreen()?.at
  const nobody = document.activeElement === document.body || !document.activeElement
  if (at?.type === 'browser' && nobody && document.hasFocus() && !dialog && !menu && !details) focusPage()
}

// Conversations: chats with Claude Code without their terminal. What is said in them is in talks.ts.

const talkPane = (chat: number) => document.querySelector<HTMLElement>(`.talk[data-chat="${chat}"]`)
const messageField = (chat: number) => talkPane(chat)?.querySelector<HTMLTextAreaElement>('.say')

/** Only chats with Claude Code have the other view, and only a core that says which one a chat has. Windows has none. */
export const hasViews = (chat: Chat): boolean => chat.view !== undefined && app.platform !== 'win32' && (chat.agent === 'claude' || isTalk(chat))

const NO_VIEW: Record<string, string> = {
  busy: 'Something is still running in this chat. Change the view when it is done.',
  asks: 'Claude Code is asking you something. Answer it first, then change the view.',
  draft: 'You typed a message that is not sent. Send it or delete it, then change the view.',
  no_conversation: 'There is no conversation yet. Send a first message, then change the view.',
  no_agent: 'Only a chat in which Claude Code runs has a conversation view.',
  refused: 'This chat stays in the terminal. The Orchestrator, its workers and some shells have no conversation view.',
}

export async function setView(id: number, view: ChatView): Promise<void> {
  const reply = await app.request('chat.setView', { chat: id, view })
  if (reply.ok) upsert(reply.result)
  else if (reply.code !== 'disconnected' && reply.code !== 'not_found') toast(NO_VIEW[reply.code] ?? sentence(reply.message))
  terminals.focus()
}

const otherView = (chat: Chat): ChatView => (isTalk(chat) ? 'terminal' : 'talk')
export const viewName = (view: ChatView): string => (view === 'talk' ? 'Conversation' : 'Terminal')
export const changeView = (chat: Chat): void => void setView(chat.id, otherView(chat))
export const viewItems = (chat: Chat): MenuItem[] => (hasViews(chat) ? [{ label: `Change to ${viewName(otherView(chat))}`, run: () => changeView(chat) }] : [])

export function changeViewHere(): void {
  const chat = chatById(get().current)
  if (chat && hasViews(chat)) changeView(chat)
  else if (chat) toast(chat.view === undefined || app.platform === 'win32' ? 'There is no conversation view here yet.' : NO_VIEW.no_agent!)
}

/** What the core says about a conversation, in the words of the window. */
const TALK_TROUBLE: Record<string, string> = {
  busy: 'Claude Code takes no message at the moment. Answer what it asks, or try again.',
  ended: 'This conversation has ended. Press Continue first.',
  no_talk: 'This chat is shown in its terminal now.',
  not_found: 'This chat has ended.',
}
export const talkTrouble = (chat: number, reply: { code: string; message: string }): string =>
  (isTalk(chatById(chat)) && TALK_TROUBLE[reply.code]) || sentence(reply.message)

/** The longest message that the core takes. */
const MESSAGE_BYTES = 256 << 10

/** Sends what is in the message field. It comes back when it could not be sent. */
export async function sendMessage(chat: Chat): Promise<void> {
  const text = draftOf(chat.key, '')
  if (!text.trim()) return
  if (new TextEncoder().encode(text).length > MESSAGE_BYTES) return toast('This message is too long: 256 KiB are the most. Put it into a file and name the file.')
  if (talkOf(chat.id).state !== 'open') return toast(talkOf(chat.id).state === 'ended' ? TALK_TROUBLE.ended! : 'Claude Code is about to start. Send it in a moment.')
  setDraft(chat.key, '')
  holds.set(chat.id, null)
  const reply = await app.request('talk.send', { chat: chat.id, text })
  if (reply.ok) return
  const since = draftOf(chat.key, '')
  setDraft(chat.key, since ? `${text}\n${since}` : text)
  toast(reply.code === 'disconnected' ? 'Your message was not sent. It is back in the field.' : talkTrouble(chat.id, reply))
}

export async function interrupt(chat: number): Promise<void> {
  const reply = await app.request('talk.interrupt', { chat })
  // It was done already.
  if (!reply.ok && !['idle', 'ended', 'disconnected'].includes(reply.code)) toast(talkTrouble(chat, reply))
}

/** `false` when it did not reach Claude Code, which has been said. An answer that came first, from another window, is fine. */
export async function answerRequest(params: Requests['talk.answer'][0]): Promise<boolean> {
  const reply = await app.request('talk.answer', params)
  if (reply.ok || reply.code === 'answered' || reply.code === 'not_found') return true
  if (reply.code !== 'disconnected') toast(talkTrouble(params.chat, reply))
  return false
}

/** Puts a text into the message field at its cursor, and sends nothing. */
function write(id: number, text: string): void {
  const chat = chatById(id)
  const field = messageField(id)
  if (!chat) return
  if (!field) return setDraft(chat.key, draftOf(chat.key, '') + text)
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
  setDraft(chat.key, field.value)
  field.focus()
}

/** What is selected in the message field, or else on the page. */
function selected(): string {
  const at = document.activeElement
  return at instanceof HTMLTextAreaElement ? at.value.slice(at.selectionStart, at.selectionEnd) : (getSelection()?.toString() ?? '')
}

/** The keyboard goes to the message field of the pane that has it, unless something else there has it already. */
function focusTalk(): boolean {
  const at = onScreen()?.at
  const chat = at && chatIn(at)
  if (!chat || !isTalk(chat)) return false
  if (!talkPane(chat.id)?.contains(document.activeElement)) messageField(chat.id)?.focus()
  return true
}
