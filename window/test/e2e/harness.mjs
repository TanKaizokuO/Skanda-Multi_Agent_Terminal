/**
 * Runs the built app for tests: its own headless compositor, its own profile,
 * socket, data folder and home. The real desktop and real files are not touched.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { _electron } from 'playwright-core'

export const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const fakeCore = join(root, 'test/fake-core.mjs')
export const realCore = join(root, '../core/target/release/core')
export const electronPath = createRequire(import.meta.url)('electron')

export async function waitFor(check, what, timeout = 8000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 15))
  }
}

export function makeSandbox() {
  const base = process.env.WINDOW_TEST_DIR ?? tmpdir()
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'w-'))
  const folders = ['home/Code/projects/PayFlow/backend', 'home/Code/projects/Nakama', 'home/Code/projects/Acme_App/Acme_Backend', 'home/Code/projects/2048_Game', 'run', 'data', 'profile', 'display']
  for (const f of folders) mkdirSync(join(dir, f), { recursive: true, mode: 0o700 })
  // Plain shells with a private history, whatever the real user has set up.
  writeFileSync(join(dir, 'home/.zshrc'), "PROMPT='%~ %# '\nHISTFILE=$HOME/.zsh_history\nPROMPT_EOL_MARK=''\n")
  writeFileSync(join(dir, 'home/.bashrc'), "PS1='\\w \\$ '\n")
  const home = join(dir, 'home')
  return { dir, home, main: join(home, 'Code/projects'), socket: join(dir, 'run/core.sock'), data: join(dir, 'data'), profile: join(dir, 'profile') }
}

/** A headless sway of our own, so that windows use the real graphics card and nobody sees them. */
export async function startDisplay(sandbox) {
  const runtime = join(sandbox.dir, 'display')
  const config = join(runtime, 'sway.conf')
  writeFileSync(config, 'xwayland disable\noutput HEADLESS-1 resolution 1920x1200 position 0 0\ndefault_border none\nfor_window [app_id=".*"] floating enable\nfor_window [title=".*"] floating enable\n')
  const env = { ...process.env, XDG_RUNTIME_DIR: runtime, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1' }
  for (const name of ['WAYLAND_DISPLAY', 'DISPLAY', 'SWAYSOCK', 'I3SOCK']) delete env[name]
  const child = spawn('sway', ['-c', config], { env, stdio: 'ignore' })
  await waitFor(() => existsSync(join(runtime, 'wayland-1')), 'the headless display')
  return { runtime, socket: 'wayland-1', stop: () => child.kill('SIGTERM') }
}

export function appEnv(sandbox, display, { core = fakeCore, shell } = {}) {
  const env = {
    ...process.env,
    HOME: sandbox.home,
    XDG_CONFIG_HOME: join(sandbox.home, '.config'),
    XDG_DATA_HOME: join(sandbox.home, '.local/share'),
    XDG_CACHE_HOME: join(sandbox.home, '.cache'),
    XDG_RUNTIME_DIR: display.runtime,
    WAYLAND_DISPLAY: display.socket,
    XDG_SESSION_TYPE: 'wayland',
    // No notifications, portals or keyrings of the real session.
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent',
    CORE_BIN: core,
    CORE_SOCKET: sandbox.socket,
    CORE_DATA_DIR: sandbox.data,
    // The real core must never reach GitHub from a test.
    CORE_GH: join(sandbox.dir, 'no-gh'),
    WINDOW_TEST: '1',
  }
  for (const name of ['DISPLAY', 'SWAYSOCK', 'I3SOCK', 'ZDOTDIR', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'NODE_OPTIONS']) delete env[name]
  if (shell) env.SHELL = shell
  return env
}

export async function launch(sandbox, env) {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: ['--ozone-platform=wayland', `--user-data-dir=${sandbox.profile}`, root],
    env,
    cwd: root,
    timeout: 20000,
    // Playwright would otherwise force a light page whatever the system says.
    colorScheme: null,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(`${m.type()}: ${m.text()}`))
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  app.process().stderr.on('data', (d) => /Uncaught|UnhandledPromise|A JavaScript error/.test(String(d)) && errors.push(`main: ${d}`))
  await page.waitForFunction(() => !!window.__test, null, { timeout: 10000 })
  return { app, page, errors }
}

export async function resize(app, width, height) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
}

/** A second window of the core, used to drive and observe it. */
export async function coreClient(path) {
  const socket = await waitFor(
    () =>
      new Promise((done) => {
        const s = connect(path)
        s.once('connect', () => done(s))
        s.once('error', () => done(null))
      }),
    'the core socket',
  )
  const pending = new Map()
  let buffer = Buffer.alloc(0)
  let id = 0
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const length = buffer.readUInt32LE(0)
      if (buffer[4] === 0) {
        const message = JSON.parse(buffer.subarray(5, 4 + length).toString())
        pending.get(message.id)?.(message)
      }
      buffer = buffer.subarray(4 + length)
    }
  })
  socket.on('error', () => {})
  const request = (method, params = {}) =>
    new Promise((done, fail) => {
      const mine = ++id
      pending.set(mine, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)))
      const body = Buffer.from(JSON.stringify({ id: mine, method, params }))
      const head = Buffer.alloc(5)
      head.writeUInt32LE(1 + body.length, 0)
      socket.write(Buffer.concat([head, body]))
    })
  await request('hello', { protocol: 1 })
  const input = (chat, text) => {
    const head = Buffer.alloc(9)
    const body = Buffer.from(text)
    head.writeUInt32LE(5 + body.length, 0)
    head[4] = 2
    head.writeUInt32LE(chat, 5)
    socket.write(Buffer.concat([head, body]))
  }
  return { request, input, close: () => socket.destroy() }
}

/** Stops the core of a sandbox and removes the sandbox. */
export async function cleanUp(sandbox) {
  if (existsSync(sandbox.socket)) {
    try {
      const core = await coreClient(sandbox.socket)
      await core.request('core.shutdown', { force: true })
      core.close()
    } catch {
      const pid = join(sandbox.data, 'core.pid')
      if (existsSync(pid)) {
        try {
          process.kill(Number(readFileSync(pid, 'utf8')))
        } catch {}
      }
    }
  }
  if (!process.env.WINDOW_TEST_KEEP) rmSync(sandbox.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

/**
 * Holds files over an element, as the file manager does, until `drop`. It goes through the browser's own drag,
 * because a File made up by the page has no path.
 */
export async function dragFiles(page, target, files) {
  const cdp = await page.context().newCDPSession(page)
  const box = await target.boundingBox()
  const send = (type) =>
    cdp.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files, dragOperationsMask: 1 } })
  await send('dragEnter')
  await send('dragOver')
  return {
    async drop() {
      await send('drop')
      await cdp.detach()
    },
  }
}

export const screen = (page) => page.evaluate(() => window.__test.screen())
export const onScreen = (page, text, timeout = 8000) =>
  page.waitForFunction((t) => window.__test.screen().includes(t), text, { timeout })
