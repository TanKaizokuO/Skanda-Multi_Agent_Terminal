/**
 * The pictures of the README: the built app with the real core, and real shells working in small
 * made-up projects. Output: PNG files in $SHOTS or a temporary folder.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, onScreen, realCore, resize, startDisplay } from './e2e/harness.mjs'

const out = process.env.SHOTS ?? join(tmpdir(), 'readme-pictures')
mkdirSync(out, { recursive: true })
const sb = makeSandbox()
const at = (name) => join(sb.main, name)
const file = (name, lines) => {
  mkdirSync(join(at(name), '..'), { recursive: true })
  writeFileSync(at(name), lines.join('\n') + '\n')
}

// Needs zsh and git.
writeFileSync(join(sb.home, '.zshrc'), "PROMPT='%F{cyan}%~%f $ '\nPROMPT_EOL_MARK=''\n")
writeFileSync(join(sb.home, '.gitconfig'), '[user]\nname = Demo\nemail = demo@example.com\n[core]\npager = cat\n[init]\ndefaultBranch = main\n[color]\nui = always\n')
const git = (name, ...args) => execFileSync('git', args, { cwd: at(name), env: { ...process.env, HOME: sb.home }, stdio: 'ignore' })

const webhooks = (body) => ['export async function deliver(send, event, tries = 3) {', ...body, '}']
file('PayFlow/package.json', ['{ "name": "payflow", "type": "module" }'])
file('PayFlow/webhooks.js', webhooks(['  await send(event)']))
git('PayFlow', 'init', '-q')
git('PayFlow', 'add', '-A')
git('PayFlow', 'commit', '-qm', 'Send webhooks')
file('PayFlow/webhooks.js', webhooks(['  for (let n = 1; n <= tries; n++) {', '    const reply = await send(event)', '    if (reply.ok) return n', '  }', "  throw new Error('not delivered')"]))
file('PayFlow/webhooks.test.js', [
  "import assert from 'node:assert/strict'", "import { test } from 'node:test'", "import { deliver } from './webhooks.js'",
  "test('delivers on the first try', async () => assert.equal(await deliver(async () => ({ ok: true }), {}), 1))",
  "test('tries again after a failed delivery', async () => {", '  let n = 0', '  assert.equal(await deliver(async () => ({ ok: ++n === 3 }), {}), 3)', '})',
  "test('gives up after three tries', () => assert.rejects(deliver(async () => ({ ok: false }), {}), /not delivered/))",
])
file('Acme_App/README.md', ['# Acme App'])
file('Acme_App/Acme_Backend/orders.sql', ['select id, total from orders;'])
file('2048_Game/index.html', ['<h1>2048</h1>'])

const display = await startDisplay(sb)
let app, page, core
const shot = async (name) => {
  for (const theme of ['dark', 'light']) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.waitForFunction((d) => matchMedia('(prefers-color-scheme: dark)').matches === d, theme === 'dark')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${name}-${theme}.png`) })
  }
}
const run = async (command, shows) => {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
  if (shows) await onScreen(page, shows)
}
/** A new chat, as a person makes one: the shell starts in the main folder and `cd` moves it. */
const chat = async (title, folder, commands) => {
  const before = new Set((await core.request('state.get')).chats.map((c) => c.id))
  await page.keyboard.press('Control+Shift+N')
  await page.waitForFunction(() => /^~\/Code\/projects \$\s*$/.test(window.__test.screen().trim()))
  await run(`cd ${folder}`, `${folder} $`)
  for (const [command, shows] of commands) await run(command, shows)
  const { id } = (await core.request('state.get')).chats.find((c) => !before.has(c.id))
  await core.request('chat.rename', { chat: id, title })
  await page.locator('#side .row .nm', { hasText: title }).waitFor()
  return id
}

try {
  const shell = '/usr/bin/zsh'
  ;({ app, page } = await launch(sb, appEnv(sb, display, { core: realCore, shell })))
  await resize(app, 1440, 900)
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  await shot('empty')

  for (const f of ['PayFlow', 'Acme_App']) await core.request('folder.pin', { path: at(f) })
  const old = [['Invoice PDF layout', 'PayFlow'], ['Refund rules', 'PayFlow'], ['Webhook signatures', 'PayFlow'], ['Delivery slots', 'Acme_App']]
  for (const [title, folder] of old) await core.request('chat.close', { chat: await chat(title, folder, [['ls', '']]), force: true })
  await chat('Order totals', 'Acme_App/Acme_Backend', [['cat orders.sql', 'select id']])
  await chat('Landing page', '2048_Game', [['ls', 'index.html']])
  await chat('Release notes', 'PayFlow', [['git log --oneline', 'Send webhooks']])
  await chat('Retry failed webhooks', 'PayFlow', [['git diff', 'not delivered'], ['node --test', 'duration_ms']])
  await page.locator('.history > .hhead').click()
  await shot('home')

  await page.keyboard.press('Control+Shift+K')
  await page.locator('.res .hrow').first().waitFor()
  await page.keyboard.type('web')
  await shot('switcher')
  await page.keyboard.press('Escape')
} finally {
  await core?.request('core.shutdown', { force: true }).catch(() => {})
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display.stop()
}
console.log(out)
