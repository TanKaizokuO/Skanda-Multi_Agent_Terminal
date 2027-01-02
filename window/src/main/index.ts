import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeTheme,
  net,
  Notification,
  protocol,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
} from 'electron'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AppEvent, Connection, ToCore } from '../shared/bridge'
import { webLink } from '../shared/links'
import type { Chat, CoreEvent, State } from '../shared/protocol'
import { inAppImage, keepCore } from './appimage'
import { agentAtWork, notice } from './attention'
import { Browser } from './browser'
import { CoreError, CoreLink } from './core'
import { editors, openFolder } from './editors'
import { Flow } from './flow'
import { browserFile, htmlAt, isShown, showHtml, WORKER_POLICY } from './html'
import { getPrefs, isTheme, lastBounds, loadPrefs, savePrefs } from './prefs'
import { dropPictures } from './picked'
import { carriers, carryOut } from './tools'
import { readThemeFile } from './theme-file'
import { checkPageAction, checkRequest, isPageId } from './validate'

const root = app.getAppPath()
const testing = !app.isPackaged && process.env.WINDOW_TEST === '1'
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const pageUrl = devUrl ?? 'app://page/index.html'

app.setName('skanda')
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
])

/** What tests read instead of the desktop: nothing is shown or opened while testing. */
const recorded = { notifications: [] as { title: string; body: string }[], links: [] as string[], folders: [] as unknown[], files: [] as string[] }
if (testing) Object.assign(globalThis, { recorded, carriers })

let window: BrowserWindow | null = null
let port: MessagePortMain | null = null
const flow = new Flow(
  // A copy of exactly these bytes: a view would drag its whole read buffer along.
  (chat, bytes) => port?.postMessage([chat, new Uint8Array(bytes)]),
  (method, params) => void link.request(method, params).catch(() => {}),
)
let closeAllowed = false
/** The page holds edits of files that are not saved, and the user has said to drop them. */
let unsaved = false
let dropping = false
const chats = new Map<number, Chat>()
const browser = new Browser({
  window: () => window,
  send: (event) => send(event),
  key: (chat) => chats.get(chat)?.key,
  askAgain(key) {
    const chat = [...chats.values()].find((c) => c.key === key)
    if (chat) link.request('tools.permit', { chat: chat.id, group: 'browser', answer: 'ask' }).catch(() => {})
  },
})
carriers.browser = (tool, args, chat) => browser.carry(tool, args, chat)

function coreBinary(): string | null {
  const name = process.platform === 'win32' ? 'core.exe' : 'core'
  if (process.env.CORE_BIN) return resolve(process.env.CORE_BIN)
  if (app.isPackaged) {
    const bundled = join(process.resourcesPath, name)
    return inAppImage(process.env, bundled) ? keepCore(bundled, app.getPath('userData')) : bundled
  }
  const built = ['release', 'debug'].map((kind) => join(root, '..', 'core', 'target', kind, name))
  return built.find((path) => existsSync(path)) ?? built[0]!
}

const send = (event: AppEvent): void => {
  if (window && !window.isDestroyed()) window.webContents.send('app-event', event)
}

let link: CoreLink

function makeLink(): CoreLink {
  return new CoreLink({
    binary: coreBinary(),
    socket: process.env.CORE_SOCKET,
    dataDir: process.env.CORE_DATA_DIR,
    logFile: join(app.getPath('userData'), 'core.log'),
    onOutput(chat, bytes) {
      if (port) flow.output(chat, bytes)
    },
    onEvent: coreEvent,
    onStatus(status: Connection) {
      if (status.state === 'connected') {
        void readChats()
        if (port) offerTools(true)
      } else {
        chats.clear()
        flow.clear()
      }
      send({ event: 'app.connection', data: status })
    },
  })
}

async function readChats(): Promise<void> {
  try {
    const state = (await link.request('state.get', {})) as State
    for (const chat of state.chats) chats.set(chat.id, chat)
  } catch {
    // The connection dropped again; the next one asks again.
  }
}

/** Tells the core that there is a page that can ask the user about tools, or none any more. An older core does not know this. */
function offerTools(on: boolean): void {
  link.request('tools.offer', { groups: on ? Object.keys(carriers) : null }).catch(() => {})
}

function coreEvent(event: CoreEvent): void {
  if (event.event === 'tool.call') {
    void carryOut(event.data).then((answer) => link.request('tool.answer', answer)).catch(() => {})
    return
  }
  if (event.event === 'chat.updated') {
    const { chat } = event.data
    const text = notice(chats.get(chat.id), chat)
    chats.set(chat.id, chat)
    if (text && window && !window.isFocused() && getPrefs().notifications) notify(text, chat.id)
  } else if (event.event === 'chat.removed') chats.delete(event.data.chat)
  send(event)
}

function notify(text: { title: string; body: string }, chat: number): void {
  if (testing) {
    recorded.notifications.push(text)
    return
  }
  if (!Notification.isSupported()) return
  const note = new Notification(text)
  note.on('click', () => {
    window?.show()
    window?.focus()
    send({ event: 'app.showChat', data: { chat } })
  })
  note.show()
}

/** A fresh private channel for terminal bytes, one per loaded page. */
function openPort(target: BrowserWindow): void {
  port?.close()
  const { port1, port2 } = new MessageChannelMain()
  port = port1
  flow.clear()
  port1.on('message', ({ data }) => {
    const message = data as ToCore
    if (Array.isArray(message)) {
      const [chat, bytes] = message
      if (Number.isInteger(chat) && chat >= 0 && chat <= 0xffffffff && bytes instanceof Uint8Array && bytes.length <= 1 << 20) {
        link.input(chat, bytes)
      }
    } else if (message && Number.isFinite(message.ack) && message.ack > 0) {
      flow.drawn(message.chat, message.ack)
    }
  })
  port1.start()
  target.webContents.postMessage('data-port', null, [port2])
}

const trusted = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
  window !== null && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url.startsWith(pageUrl)

function on(channel: string, handle: (...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    if (trusted(event)) handle(...args)
  })
}

function invoke(channel: string, handle: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('refused')
    return handle(...args)
  })
}

function registerIpc(): void {
  invoke('ready', () => {
    // A new page holds no edits.
    unsaved = dropping = false
    // Nor does it know the web pages of the one before.
    browser.closeAll()
    openPort(window!)
    offerTools(true)
    const { theme, notifications } = getPrefs()
    return { connection: link.status, theme, notifications, maximized: window!.isMaximized(), editors: testing ? [{ id: 'code', name: 'VS Code' }] : editors() }
  })
  invoke('request', async (method, params) => {
    const clean = checkRequest(method, params)
    if (!clean) return { ok: false, code: 'invalid_params', message: 'That request is not allowed.' }
    // GitHub is not asked while nobody can see the answer. The page cannot tell: it goes on drawing when hidden.
    if (method === 'pull.get' && (!window?.isVisible() || window.isMinimized())) return { ok: false, code: 'hidden', message: '' }
    flow.asked(method, clean)
    try {
      return { ok: true, result: await link.request(method as string, clean) }
    } catch (error) {
      const code = error instanceof CoreError ? error.code : 'internal'
      return { ok: false, code, message: (error as Error).message }
    }
  })
  invoke('choose-folder', async () => {
    const picked = await dialog.showOpenDialog(window!, {
      title: 'Choose your main folder',
      defaultPath: homedir(),
      properties: ['openDirectory', 'createDirectory'],
    })
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  })
  invoke('import-theme', async () => {
    const picked = await dialog.showOpenDialog(window!, {
      title: 'Import a Ghostty or Warp theme',
      defaultPath: homedir(),
      // Ghostty's theme files have no extension, so no filter.
      properties: ['openFile', 'showHiddenFiles'],
    })
    const path = picked.canceled ? undefined : picked.filePaths[0]
    return path ? readThemeFile(path) : null
  })
  invoke('read-clipboard', () => clipboard.readText())
  on('write-clipboard', (text) => {
    if (typeof text === 'string' && text.length <= 16 << 20) clipboard.writeText(text)
  })
  on('open-link', (url) => {
    const safe = webLink(url)
    if (!safe) return
    if (testing) recorded.links.push(safe)
    else void shell.openExternal(safe)
  })
  on('window', (action) => {
    if (action === 'minimize') window?.minimize()
    else if (action === 'maximize') window?.isMaximized() ? window.unmaximize() : window?.maximize()
    else if (action === 'close') window?.close()
  })
  on('close-answer', (answer) => void closeAnswer(answer))
  on('unsaved', (value) => {
    if (typeof value === 'boolean') unsaved = value
  })
  on('set-theme', (theme) => {
    if (!isTheme(theme)) return
    nativeTheme.themeSource = theme
    savePrefs({ theme })
  })
  on('set-notifications', (on) => {
    if (typeof on === 'boolean') savePrefs({ notifications: on })
  })
  invoke('open-folder', (path, editor) => {
    if (!testing) return openFolder(path, editor)
    recorded.folders.push([path, editor])
    return true
  })
  invoke('show-html', (text) => {
    if (typeof text !== 'string' || text.length > 8 << 20) throw new Error('refused')
    return showHtml(text)
  })
  invoke('open-in-browser', async (root, path) => {
    const clean = checkRequest('files.where', { root, path })
    if (!clean) return { ok: false, code: 'invalid_params', message: 'That request is not allowed.' }
    try {
      const file = browserFile(((await link.request('files.where', clean)) as { path: string }).path)
      if (!file) return { ok: false, code: 'refused', message: 'Only HTML files are opened in the browser.' }
      if (testing) recorded.files.push(file)
      const problem = testing ? '' : await shell.openPath(file)
      return problem ? { ok: false, code: 'failed', message: problem } : { ok: true, result: null }
    } catch (error) {
      return { ok: false, code: error instanceof CoreError ? error.code : 'internal', message: (error as Error).message }
    }
  })
  on('retry', () => link.retry())
  on('page', (id, action) => {
    const clean = checkPageAction(action)
    if (isPageId(id) && clean) browser.act(id, clean)
  })
  invoke('page-picture', (id) => (isPageId(id) ? browser.picture(id) : null))
  on('page-keys', (letters, tabs) => {
    if (typeof letters === 'string' && /^[a-z]{0,26}$/.test(letters) && Number.isInteger(tabs)) browser.setKeys({ letters, tabs: tabs as number })
  })
}

async function closeAnswer(answer: unknown): Promise<void> {
  if (answer === 'discard') {
    dropping = true
    // Closing goes on, and may still ask about agents at work.
    return window?.close()
  }
  // Only for the close that was asked about.
  if (answer === 'cancel') dropping = false
  if (answer === 'stop') {
    const stopping = link.request('core.shutdown', { force: true })
    // The core leaves after answering; do not start another one.
    link.stop()
    await Promise.race([stopping.catch(() => {}), new Promise((done) => setTimeout(done, 1500))])
  } else if (answer !== 'keep') return
  closeAllowed = true
  window?.close()
}

function createWindow(): void {
  const mac = process.platform === 'darwin'
  closeAllowed = false
  unsaved = dropping = false
  window = new BrowserWindow({
    ...lastBounds(),
    minWidth: 720,
    minHeight: 460,
    show: false,
    title: 'Skanda',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151c25' : '#e9ecea',
    ...(mac ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 13 } } : { frame: false }),
    webPreferences: {
      preload: join(root, 'out/preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Output is drawn at the same pace in a hidden window, so the core is not held back.
      backgroundThrottling: false,
      spellcheck: false,
      additionalArguments: testing ? ['--window-testing'] : [],
    },
  })
  const win = window
  if (getPrefs().maximized) win.maximize()
  win.once('ready-to-show', () => win.show())
  let saving: NodeJS.Timeout | undefined
  const remember = () => {
    clearTimeout(saving)
    saving = setTimeout(() => {
      if (!win.isDestroyed() && !win.isMinimized() && !win.isFullScreen()) savePrefs({ bounds: win.getNormalBounds(), maximized: win.isMaximized() })
    }, 400)
  }
  for (const change of ['resize', 'move', 'maximize', 'unmaximize'] as const) win.on(change as 'resize', remember)
  win.on('maximize', () => send({ event: 'app.maximized', data: { maximized: true } }))
  win.on('unmaximize', () => send({ event: 'app.maximized', data: { maximized: false } }))
  win.on('close', (event) => {
    // A page that has crashed cannot ask; the shells are safe in the core either way.
    if (closeAllowed || win.webContents.isCrashed()) return
    const edits = unsaved && !dropping
    if (!edits && ![...chats.values()].some(agentAtWork)) return
    event.preventDefault()
    send({ event: 'app.confirmClose', data: { unsaved: edits } })
  })
  win.webContents.on('focus', () => browser.tookKeyboard())
  win.webContents.on('render-process-gone', () => {
    offerTools(false)
    // Without the app's page nothing would show that an agent uses one, or stop it.
    browser.closeAll()
  })
  win.on('closed', () => {
    offerTools(false)
    browser.closeAll()
    window = null
    port?.close()
    port = null
    flow.clear()
  })
  void win.loadURL(pageUrl)
}

/** With Ctrl or ⌘, what a frame does by itself: copy, select all and scroll, and on macOS what the menu has. */
const FRAME_KEYS = process.platform === 'darwin' ? /^([acqhm]|home|end|arrow.*)$/i : /^([ac]|insert|home|end|arrow.*)$/i

function lockDown(): void {
  app.on('web-contents-created', (_, contents) => {
    // Only a web page in a pane may go somewhere else. Where to, `browser.ts` decides; the same for its new windows.
    contents.on('will-navigate', (event) => {
      if (!browser.has(contents)) event.preventDefault()
    })
    // The frame of an HTML file shows that file and nothing else: no link and no refresh leads it away.
    contents.on('will-frame-navigate', (event) => {
      if (browser.has(contents)) return
      if (event.isMainFrame || !isShown(event.url)) event.preventDefault()
    })
    // The app's keys work in that frame too. They are taken from it, or the page could hear them a second time.
    contents.on('before-input-event', (event, input) => {
      if (contents !== window?.webContents) return
      const at = contents.focusedFrame
      if (!at || at === contents.mainFrame || input.type !== 'keyDown' || input.alt || !(input.control || input.meta)) return
      if (!input.shift && FRAME_KEYS.test(input.key)) return
      event.preventDefault()
      const { key, code, control: ctrlKey, alt: altKey, shift: shiftKey, meta: metaKey } = input
      send({ event: 'app.frameKey', data: { key, code, ctrlKey, altKey, shiftKey, metaKey } })
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Everything is refused but the list of installed fonts, and that only to the app's own page, not to a frame in it.
    const fonts = (permission: string, own: boolean, from: string | undefined) => permission === 'local-fonts' && own && !!from?.startsWith(pageUrl)
    contents.session.setPermissionRequestHandler((wc, permission, done, details) => done(fonts(permission, details.isMainFrame, wc?.getURL())))
    contents.session.setPermissionCheckHandler((wc, permission, _, details) => fonts(permission, details.isMainFrame, wc?.getURL()))
  })
  // Without an answer the first certificate of the user would be sent.
  app.on('select-client-certificate', (event, _contents, _url, _list, done) => {
    event.preventDefault()
    done()
  })
}

/** No menu keys may take keys from the shell. macOS needs a little menu to work at all. */
function setMenu(): void {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null)
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
    ]),
  )
}

function servePage(): void {
  const folder = join(root, 'out/renderer')
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'shown') return htmlAt(request.url)
    const file = resolve(folder, '.' + decodeURIComponent(url.pathname))
    if (url.host !== 'page' || !file.startsWith(folder + sep)) return new Response(null, { status: 404 })
    const found = await net.fetch(pathToFileURL(file).href)
    // A worker does not have the policy of the page that starts it.
    if (!/\.mjs$|[\\/]workers[\\/]/.test(file)) return found
    return new Response(found.body, { status: found.status, headers: { 'Content-Type': 'text/javascript', 'Content-Security-Policy': WORKER_POLICY } })
  })
}

lockDown()
// A second start only brings the open window forward. Each profile folder has its own lock.
const first = app.requestSingleInstanceLock()
if (!first) app.quit()
app.on('second-instance', () => {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.focus()
})

app.whenReady().then(async () => {
  if (!first) return
  // The app itself asks the network for nothing, and files it shows must not either: the policies of the page and of its
  // frames refuse that, and here no address leads anywhere. Web pages in a pane have a session of their own.
  // A test can leave the network on, to try the policies alone.
  if (!devUrl && !(testing && process.env.WINDOW_TEST_NET === '1')) await session.defaultSession.setProxy({ proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
  loadPrefs()
  nativeTheme.themeSource = getPrefs().theme
  setMenu()
  servePage()
  link = makeLink()
  registerIpc()
  link.start()
  createWindow()
  void dropPictures()
  app.on('activate', () => {
    if (!window) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('will-quit', () => link?.stop())
