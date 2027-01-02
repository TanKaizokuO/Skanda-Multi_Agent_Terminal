/**
 * Pictures of the built app at 1440x900, dark and light, beside the same screens
 * of mock/looks/glass.html. Uses the fake core. Output: $SHOTS or a temporary folder.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, resize, root, startDisplay, waitFor } from './e2e/harness.mjs'

const out = process.env.SHOTS ?? join(tmpdir(), 'window-shots')
mkdirSync(out, { recursive: true })
const sb = makeSandbox()
for (const f of ['Acme_App/Acme_Mobile', 'Crack_DSA', 'PayFlow']) mkdirSync(join(sb.main, f), { recursive: true })
const display = await startDisplay(sb)
let app, page, core
const at = (name) => join(sb.main, name)

const shot = async (name) => {
  await page.waitForTimeout(350)
  await page.screenshot({ path: join(out, `${name}.png`) })
}
const theme = async (name) => {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), name)
  await page.waitForFunction((d) => matchMedia('(prefers-color-scheme: dark)').matches === d, name === 'dark')
}
const both = async (name) => {
  for (const t of ['dark', 'light']) {
    await theme(t)
    await shot(`${name}-${t}`)
  }
}

const dim = '\x1b[90m', red = '\x1b[31m', green = '\x1b[32m', amber = '\x1b[33m', cyan = '\x1b[36m', bold = '\x1b[1m', off = '\x1b[0m'
const screenful = (lines) => '\x1bc' + lines.join('\r\n')

try {
  ;({ app, page } = await launch(sb, appEnv(sb, display)))
  await resize(app, 1440, 900)
  core = await coreClient(sb.socket)
  await page.locator('#first').waitFor()
  await both('first-launch')

  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  await both('empty')

  for (const f of ['Acme_App', '2048_Game']) await core.request('folder.pin', { path: at(f) })
  const hours = (h) => Date.now() - h * 3600e3
  await core.request('test.history', {
    items: [
      ['Add two-pointer problems', 'Crack_DSA', 2], ['Stock count screen', 'Acme_App/Acme_Mobile', 25], ['Retry failed webhooks', 'PayFlow', 49],
      ['Delivery slot rules', 'Acme_App', 50], ['Compare date libraries', '', 73], ['OTP login expiry', 'Acme_App/Acme_Backend', 97],
      ['Invoice PDF layout', 'PayFlow', 145], ['Order list pagination', 'Acme_App', 26],
    ].map(([title, f, h], i) => ({ title, folder: f ? at(f) : sb.main, closedAt: hours(h), outside: i === 7 })),
  })
  const make = async (folder, title, patch, lines) => {
    const chat = await core.request('chat.create', { folder: at(folder), cols: 100, rows: 30 })
    await core.request('chat.rename', { chat: chat.id, title })
    await core.request('test.patch', { chat: chat.id, patch })
    await core.request('test.print', { chat: chat.id, text: screenful(lines) })
    return chat.id
  }
  const start = (folder, agent) => [
    `${cyan}~/Code/projects${off} $ cd ${folder}`,
    `${cyan}~/Code/projects/${folder}${off} $ ${agent}`,
    `${dim}${agent} · agent in ~/Code/projects/${folder}${off}`,
  ]
  const sync = await make('Acme_App', 'Fix order sync', { agent: 'claude', home: at('Acme_App'), status: 'needs_you', untouched: false }, [
    ...start('Acme_App', 'claude'),
    `${amber}>${off} ${bold}orders placed offline sometimes never reach the server. fix order sync${off}`,
    `${dim}  Reading Acme_Mobile/lib/sync/order_queue.dart${off}`,
    `${dim}  Reading Acme_Backend/src/orders/sync.ts${off}`,
    `${dim}  Searching for "markSynced"   3 results${off}`, '',
    'The queue marks an order as synced before the server answers, so a dropped connection loses it.',
    'It should mark the order only after the server says yes, and retry otherwise.', '',
    `${dim}  order_queue.dart${off}`,
    `${red}-   await db.markSynced(order.id);${off}`, `${red}-   await api.send(order);${off}`,
    `${green}+   final res = await api.send(order);${off}`, `${green}+   if (res.ok) await db.markSynced(order.id);${off}`, '',
    `${dim}  Running tests   18 passed${off}`, '',
    'A retry can create the same order twice if the first reply was only slow.',
    `${amber}Add the key to Acme_Backend, with a database migration? (y/n)${off} `,
  ])
  await make('Acme_App/Acme_Backend', 'Push alerts', { agent: 'codex', home: at('Acme_App'), status: 'working', untouched: false }, [
    ...start('Acme_App/Acme_Backend', 'codex'), `${dim}  Running tests${off}`,
  ])
  await make('2048_Game', 'Landing page', { agent: 'claude', home: at('2048_Game'), status: 'idle', untouched: false }, [
    ...start('2048_Game', 'claude'), 'Done. The sign-up button now shows without scrolling.',
  ])
  const sandbox = await make('Crack_DSA', 'Sandbox tests', { agent: 'codex', home: at('Crack_DSA'), status: 'finished', untouched: false, copy: { ready: true, filesChanged: 4 } }, [
    ...start('Crack_DSA', 'codex'),
    `${amber}>${off} ${bold}add tests for the sandbox runner: time limit and memory limit${off}`,
    `${dim}  Reading sandbox/runner.py${off}`, `${dim}  Writing tests/test_limits.py${off}`, `${dim}  Running tests   12 passed${off}`, '',
    'Done. Both limits are now tested, and one bug in the memory check is fixed.', '',
    `${cyan}~/Code/projects/Crack_DSA${off} $ `,
  ])

  const open = async (title) => {
    await page.locator('#side .row .nm', { hasText: title }).click()
    await waitFor(() => page.evaluate(() => window.__test.screen().trim().length > 0), 'the output')
  }
  await open('Fix order sync')
  await page.locator('.history > .hhead').click()
  await both('main')
  await open('Sandbox tests')
  await both('copy-ready')
  await open('Fix order sync')
  await page.keyboard.press('Control+Shift+K')
  await page.locator('.res .hrow').first().waitFor()
  await both('switcher')
  await page.keyboard.press('Escape')
  // Accounts: none yet, the form, three of them, the question about a removal, and the one after a limit.
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const scrolled = (name) => settings.getByText(name).first().evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+,')
  await settings.getByRole('button', { name: 'Add an account' }).click()
  await scrolled('Accounts')
  await both('accounts-new')
  const add = (agent, name) => core.request('account.add', { agent, name })
  const work = await add('claude', 'Work')
  await add('claude', 'Client with a very long name that does not fit')
  await add('codex', 'Work')
  await settings.getByRole('button', { name: 'Cancel' }).click()
  await scrolled('Accounts')
  await both('accounts')
  await settings.getByRole('button', { name: 'Remove Work' }).first().click()
  await both('accounts-remove')
  await page.keyboard.press('Escape')
  await open('Fix order sync')
  const shown = await page.evaluate(() => window.__test.view().current)
  await core.request('test.patch', { chat: shown, patch: { agent: 'claude', status: 'needs_you', limited: true, account: work.id } })
  await both('accounts-limit')
  await page.locator('#side .row', { hasText: 'Fix order sync' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Account…' }).click()
  await both('accounts-chat')
  await page.keyboard.press('Escape')
  await core.request('test.patch', { chat: shown, patch: { limited: false, account: null } })

  // The smallest window allowed, with the longest top line.
  await open('Sandbox tests')
  await resize(app, 720, 460)
  await both('smallest')
  await resize(app, 1440, 900)

  const lead = await make('PayFlow', 'Orchestrator', { agent: 'claude', home: at('PayFlow'), status: 'finished', untouched: false, orchestrator: true }, [
    ...start('PayFlow', 'claude'),
    `${amber}>${off} ${bold}add refunds: the API, the page and the e-mail${off}`, '',
    'I started three workers. The one on the page needs you: please answer in its chat.',
  ])
  const { key } = (await core.request('test.chats')).find((c) => c.id === lead)
  for (const [title, status, filesChanged] of [['Refund API', 'finished', 5], ['Refund page', 'needs_you', 2], ['Refund e-mail', 'working', 0]]) {
    const copy = { ready: status === 'finished', filesChanged }
    await make('PayFlow', title, { agent: 'claude', home: at('PayFlow'), status, untouched: false, parent: key, copy }, [...start('PayFlow', 'claude')])
  }
  await open('Orchestrator')
  await page.locator('#side .row', { hasText: 'Orchestrator' }).hover()
  await both('orchestrator')
  await page.locator('#side').getByRole('button', { name: 'Close Orchestrator' }).click()
  await both('orchestrator-close')
  await page.keyboard.press('Escape')

  // The same screens of the mock.
  const mock = join(root, '../mock/looks/glass.html')
  const id = await app.evaluate(async ({ BrowserWindow }, file) => {
    const w = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, frame: false })
    await w.loadFile(file)
    return w.id
  }, mock)
  const inMock = (code) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.fromId(a.id).webContents.executeJavaScript(a.code), { id, code })
  const screens = {
    main: 'ACT.reset()',
    'copy-ready': 'ACT.reset(); S.current = S.chats[3].id; render()',
    switcher: "ACT.reset(); S.dialog = {type:'switch', q:'', i:0}; render()",
    'first-launch': 'ACT.first()',
    empty: 'ACT.reset(); ACT.emptystate()',
  }
  for (const [name, code] of Object.entries(screens)) {
    for (const t of ['dark', 'light']) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await inMock(`UI.mockOpen = false; UI.theme = '${t}'; ${code}; document.documentElement.dataset.theme = '${t}'; render()`)
      await new Promise((done) => setTimeout(done, 500))
      const png = await app.evaluate(async ({ BrowserWindow }, id) => (await BrowserWindow.fromId(id).webContents.capturePage()).toPNG().toString('base64'), id)
      writeFileSync(join(out, `mock-${name}-${t}.png`), Buffer.from(png, 'base64'))
    }
  }
  console.log(out)
} finally {
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display.stop()
}
