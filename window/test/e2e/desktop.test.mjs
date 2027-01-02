/**
 * Control of the desktop as the user sees it: the switch, the question, the mark, Stop, the end of the time and the
 * list of actions. The built app against the fake core, which controls nothing. Steps run in order on one window.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, resize, startDisplay } from './harness.mjs'

const NAME = 'See and use your desktop'
let sb, display, app, page, errors, core, chat

const question = () => page.getByRole('alertdialog', { name: 'An agent asks' })
const mark = () => page.getByRole('region', { name: 'Control of the desktop' })
const list = () => page.getByRole('dialog', { name: 'Desktop actions' })
const ask = async () => {
  await core.request('test.ask', { chat, group: 'computer' })
  await question().waitFor()
}
const allow = async () => {
  await ask()
  await question().getByRole('button', { name: 'Allow for 15 minutes' }).click()
  await mark().waitFor()
}
const settings = async (steps) => {
  await page.keyboard.press('Control+,')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  await steps()
  await page.keyboard.press('Escape')
}
/** For a look by eye, when a folder for it is given. */
const picture = async (name) => {
  const folder = process.env.WINDOW_TEST_PICTURES
  if (!folder) return
  mkdirSync(folder, { recursive: true })
  for (const theme of ['dark', 'light']) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, theme === 'dark')
    await page.screenshot({ path: join(folder, `${name}-${theme}.png`) })
  }
}

before(async () => {
  sb = makeSandbox()
  display = await startDisplay(sb)
  ;({ app, page, errors } = await launch(sb, appEnv(sb, display)))
  await resize(app, 1280, 860)
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  chat = (await core.request('chat.create', { cols: 80, rows: 24 })).id
  await core.request('chat.rename', { chat, title: 'painter' })
  await page.locator('.row', { hasText: 'painter' }).first().click()
})

after(async () => {
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

test('a computer that cannot have it says why, and the switch does nothing', async () => {
  const why = 'Skanda cannot control apps on GNOME yet.'
  await core.request('test.control', { problem: why })
  await settings(async () => {
    await page.getByText(why).waitFor()
    assert.ok(await page.getByRole('switch', { name: NAME }).isDisabled())
    await page.getByRole('switch', { name: NAME }).scrollIntoViewIfNeeded()
    await picture('unsupported')
  })
  await core.request('test.control', { problem: null })
})

test('it is off until the user switches it on', async () => {
  await settings(async () => {
    const one = page.getByRole('switch', { name: NAME })
    assert.equal(await one.getAttribute('aria-checked'), 'false')
    assert.equal(await page.getByText('--stop-control').count(), 0)
    await one.click()
    await page.getByRole('switch', { name: NAME, checked: true }).waitFor()
    await page.getByText('--stop-control').scrollIntoViewIfNeeded()
    await picture('settings')
  })
  assert.equal(await mark().count(), 0)
})

test('the question names the time, and the mark shows who has control, for how long, and Stop', async () => {
  await ask()
  await question().getByText('whatever you can do on this computer').waitFor()
  await picture('question')
  await question().getByRole('button', { name: 'Allow for 15 minutes' }).click()
  await mark().getByText('The agent in painter controls this computer').waitFor()
  await mark().getByText('15 min left').waitFor()
  await mark().getByText('Ctrl+Alt+Esc stops it').waitFor()
})

test('the list shows what the agent did, and goes on while it is open', async () => {
  await core.request('test.control', { chat, action: { tool: 'click', window: 'Notes', x: 300, y: 200 } })
  await mark().getByRole('button', { name: 'What it did' }).click()
  await list().getByText('Clicked at 300, 200 in Notes').waitFor()
  await core.request('test.control', { chat, action: { tool: 'type_text', window: 'Notes', characters: 12 } })
  await list().getByText('Typed 12 characters in Notes').waitFor()
  await core.request('test.control', { chat, action: { tool: 'press_keys', window: 'Notes', keys: 'Ctrl+S', done: false } })
  await list().getByText('did not work').waitFor()
  assert.match(await list().getByRole('listitem').first().innerText(), /Pressed Ctrl\+S/)
  await picture('list')
  await page.keyboard.press('Escape')
  await list().waitFor({ state: 'detached' })
  // Also from the menu of the chat.
  await page.locator('.row', { hasText: 'painter' }).first().click({ button: 'right' })
  await page.getByText('Desktop actions…').click()
  await list().waitFor()
})

test('Stop can be pressed over a dialog, and the chat is refused until the user lets it ask again', async () => {
  await mark().getByRole('button', { name: 'Stop' }).click()
  await mark().waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  const { tools } = await core.request('state.get')
  assert.equal(tools.control, null)
  assert.deepEqual(tools.answers, [{ chat, group: 'computer', allow: false }])
  await settings(async () => {
    await page.getByRole('button', { name: 'Ask again in painter' }).click()
    await page.getByRole('button', { name: 'Ask again in painter' }).waitFor({ state: 'detached' })
  })
})

test('Stop is reached with the keyboard alone', async () => {
  await allow()
  await mark().getByRole('button', { name: 'Stop' }).focus()
  await page.keyboard.press('Enter')
  await mark().waitFor({ state: 'detached' })
  await core.request('tools.permit', { chat, group: 'computer', answer: 'ask' })
})

test('the time runs out by itself, in sight', async () => {
  await core.request('test.control', { time: 3000 })
  await allow()
  await mark().getByText(/^[123] s left$/).waitFor()
  await mark().waitFor({ state: 'detached' })
  assert.deepEqual((await core.request('state.get')).tools.answers, [])
  assert.deepEqual(errors.filter((e) => !e.includes('task queue exceeded')), [])
})
