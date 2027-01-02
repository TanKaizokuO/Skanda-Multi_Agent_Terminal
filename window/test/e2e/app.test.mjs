/** The built app against the fake core, in a headless compositor. Steps run in order on one window. */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, dragFiles, launch, makeSandbox, onScreen, resize, screen, startDisplay, waitFor } from './harness.mjs'

let sb, display, env, app, page, errors, core

before(async () => {
  sb = makeSandbox()
  display = await startDisplay(sb)
  env = appEnv(sb, display)
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
  core = await coreClient(sb.socket)
})

after(async () => {
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

const folder = (name) => join(sb.main, name)
const row = (name) => page.locator('#side .row', { has: page.locator('.nm', { hasText: name }) })
const head = (path) => page.locator(`#side .fhead[data-folder="${path}"]`)
const chats = () => core.request('test.chats')
const calls = () => core.request('test.calls')
const current = () => page.evaluate(() => window.__test.view().current)
const run = async (command) => {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}
const newChat = async () => {
  const before = await current()
  await page.locator('.newchat').click()
  await page.waitForFunction((b) => window.__test.view().current !== b, before)
  await onScreen(page, '$')
}
const recorded = () => app.evaluate(() => globalThis.recorded)
const headOrder = () => page.locator('#side .group.pinned .fhead').evaluateAll((all) => all.map((e) => e.dataset.folder))

test('first launch asks for a main folder with a native chooser', async () => {
  await page.locator('#first h1', { hasText: 'Choose your main folder' }).waitFor()
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, sb.main)
  await page.getByRole('button', { name: 'Choose folder…' }).click()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  assert.equal((await core.request('state.get')).mainFolder, sb.main)
})

test('the empty state opens a shell with Enter, and typing reaches it', async () => {
  await page.keyboard.press('Enter')
  await onScreen(page, '$')
  await run('hello there')
  await onScreen(page, 'hello: ran')
  await row('hello there').waitFor()
  assert.equal((await page.evaluate(() => window.__test.report())).webgl, true)
})

test('a new chat from the button and from the keys', async () => {
  await newChat()
  await run('second')
  await onScreen(page, 'second: ran')
  await page.keyboard.press('Control+Shift+N')
  await waitFor(async () => (await chats()).length === 3, 'a third chat')
  await onScreen(page, '$')
  await run('third')
  await onScreen(page, 'third: ran')
})

test('cd moves the chat to its folder and shows the inner folder', async () => {
  await run(`cd ${folder('Nakama')}`)
  await head(folder('Nakama')).waitFor()
  await page.locator('#topline .path', { hasText: 'Nakama' }).waitFor()
})

test('+ beside a folder opens a chat there; its name hides and shows its chats', async () => {
  const nakama = page.locator('#side .group', { has: page.locator(`.fhead[data-folder="${folder('Nakama')}"]`) })
  const name = head(folder('Nakama')).locator('.fname')
  const count = (await chats()).length
  const inside = await nakama.locator('.row').count()
  await head(folder('Nakama')).hover()
  await head(folder('Nakama')).getByRole('button', { name: 'New chat in Nakama' }).click()
  await waitFor(async () => (await chats()).length === count + 1, 'a chat in the folder')
  await page.locator('#topline .path', { hasText: 'Nakama' }).waitFor()
  await waitFor(async () => (await nakama.locator('.row').count()) === inside + 1, 'its row')

  const id = await current()
  await name.click()
  await waitFor(async () => (await nakama.locator('.row').count()) === 0, 'the rows to hide')
  assert.equal(await name.getAttribute('aria-expanded'), 'false')
  assert.equal(await name.locator('.num').textContent(), String(inside + 1))
  assert.equal((await chats()).length, count + 1, 'no chat was opened')
  assert.equal(await current(), id, 'the chat stays on screen')
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('prefs')).folded), [folder('Nakama')])

  // What a hidden chat is doing still shows.
  await core.request('test.patch', { chat: id, patch: { agent: 'claude', status: 'working' } })
  await name.locator('.mark.working').waitFor()
  await core.request('test.patch', { chat: id, patch: { agent: null, status: 'shell' } })
  await name.locator('.mark').waitFor({ state: 'detached' })

  await name.click()
  await waitFor(async () => (await nakama.locator('.row').count()) === inside + 1, 'the rows to come back')

  // The key does what the + does, for the folder on screen, also when it is folded.
  await name.click()
  await waitFor(async () => (await nakama.locator('.row').count()) === 0, 'the rows to hide again')
  await page.keyboard.press('Control+Shift+D')
  await waitFor(async () => (await nakama.locator('.row').count()) === inside + 2, 'a chat from the key, and the rows shown')
  const added = await current()
  assert.notEqual(added, id)
  assert.equal((await chats()).find((c) => c.id === added).cwd, folder('Nakama'))
  await core.request('chat.close', { chat: added })
  await waitFor(async () => (await nakama.locator('.row').count()) === inside + 1, 'the row to go')
})

test('pin and unpin by right click and by the button', async () => {
  await head(folder('Nakama')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin folder' }).click()
  await page.locator('#side .group.pinned', { hasText: 'Nakama' }).waitFor()
  await head(sb.main).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin folder' }).click()
  await page.locator('#side .group.pinned', { hasText: 'projects' }).waitFor()
  await head(sb.main).hover()
  await head(sb.main).getByRole('button', { name: 'Unpin projects' }).click()
  await waitFor(async () => (await headOrder()).length === 1, 'one pin left')
  await head(folder('Nakama')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Unpin folder' }).click()
  await waitFor(async () => (await headOrder()).length === 0, 'no pins')
})

test('pins are reordered by dragging and from the menu', async () => {
  for (const path of [folder('PayFlow'), folder('2048_Game'), folder('Nakama')]) await core.request('folder.pin', { path })
  await waitFor(async () => (await headOrder()).length === 3, 'three pins')
  // At the edge of a pin; its middle would put the folder into it.
  await head(folder('Nakama')).dragTo(head(folder('PayFlow')), { targetPosition: { x: 40, y: 3 } })
  await waitFor(async () => (await headOrder())[0] === folder('Nakama'), 'the dragged pin first')
  assert.deepEqual((await core.request('state.get')).pinned, [folder('Nakama'), folder('PayFlow'), folder('2048_Game')])
  await head(folder('Nakama')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  await waitFor(async () => (await headOrder())[1] === folder('Nakama'), 'moved down')
  assert.deepEqual((await core.request('state.get')).pinned, [folder('PayFlow'), folder('Nakama'), folder('2048_Game')])
})

test('a folder dragged onto another one becomes part of it, until it is taken out', async () => {
  const [a, b] = [folder('PayFlow'), folder('Nakama')]
  const group = page.locator('#side .group', { has: page.locator(`.fhead[data-folder="${a}"]`) })
  const pinned = (await core.request('state.get')).pinned
  const before = (await chats()).filter((c) => c.folder === b).length
  assert.ok(before > 0)
  await head(b).dragTo(head(a))
  await head(b).waitFor({ state: 'detached' })
  assert.deepEqual((await core.request('state.get')).joined, [{ path: b, into: a }])
  await waitFor(async () => (await group.locator('.row').count()) === before, 'the chats under the other folder')
  await group.locator('.row .in', { hasText: 'Nakama' }).first().waitFor()
  await page.locator('.toast', { hasText: 'Nakama is now part of PayFlow' }).waitFor()

  // One line of tabs, and the key opens the new chat in the folder that took the other one in.
  await group.locator('.row .open').first().click()
  await page.keyboard.press('Control+Shift+D')
  await waitFor(async () => (await group.locator('.row').count()) === before + 1, 'a new chat')
  const added = await current()
  assert.equal((await chats()).find((c) => c.id === added).cwd, a)
  assert.equal(await page.locator('.tab').count(), before + 1)
  await core.request('chat.close', { chat: added })

  await head(a).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'New chat in Nakama' }).waitFor()
  await page.getByRole('menuitem', { name: 'Take Nakama out' }).click()
  await head(b).waitFor()
  await waitFor(async () => (await group.locator('.row').count()) === 0, 'its chats to go back')
  const after = await core.request('state.get')
  assert.deepEqual([after.joined, after.pinned], [[], pinned], 'everything as before')

  // The same from one of its chats, in the sidebar and in the tabs.
  const own = page.locator('#side .group', { has: page.locator(`.fhead[data-folder="${b}"]`) }).locator('.row')
  for (const place of ['#side .group .row', '#topline .tab']) {
    await own.first().locator('.open').click()
    await own.first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: /^Take / }).count(), 0, 'nothing to take out')
    await page.keyboard.press('Escape')
    await head(b).dragTo(head(a))
    await head(b).waitFor({ state: 'detached' })
    await page.locator(place).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Take Nakama out of PayFlow' }).click()
    await head(b).waitFor()
    await waitFor(async () => (await own.count()) === before, 'its chats to go back')
  }
})

test('rename from the sidebar and from the top line', async () => {
  await row('second').locator('.open').dblclick()
  await page.getByRole('textbox', { name: 'Chat name' }).fill('Fix the login')
  await page.keyboard.press('Enter')
  await row('Fix the login').waitFor()
  await page.locator('#topline .name').dblclick()
  await page.getByRole('textbox', { name: 'Chat name' }).fill('not kept')
  await page.keyboard.press('Escape')
  await page.locator('#topline .name', { hasText: 'Fix the login' }).waitFor()
  assert.ok((await chats()).some((c) => c.title === 'Fix the login' && c.titleSet))
})

test('closing a used chat moves it to history; hover shows the close button', async () => {
  const count = (await chats()).length
  await row('Fix the login').hover()
  await row('Fix the login').getByRole('button', { name: 'Close Fix the login' }).click()
  await waitFor(async () => (await chats()).length === count - 1, 'one chat fewer')
  await row('Fix the login').waitFor({ state: 'detached' })
  await head(sb.main).hover()
  await head(sb.main).getByRole('button', { name: 'New chat in projects' }).click()
  assert.equal(await page.locator('.hlist').count(), 0, 'history starts closed')
  await page.locator('.history > .hhead').click()
  await page.locator('.hlist .hrow', { hasText: 'Fix the login' }).waitFor()
})

test('history search, the outside group, and resuming an old chat', async () => {
  await core.request('test.history', {
    items: [
      { folder: folder('PayFlow'), title: 'Add refunds' },
      { folder: folder('Nakama'), title: 'Tidy the parser', agent: 'codex' },
      { folder: folder('PayFlow'), title: 'Started in another terminal', outside: true },
    ],
  })
  const search = page.getByRole('textbox', { name: 'Search history' })
  await page.locator('.hlist .hrow', { hasText: 'Add refunds' }).waitFor()
  await page.locator('.hlist .hhead', { hasText: 'Outside this app' }).waitFor()
  await search.fill('parser')
  await page.locator('.hlist .hrow', { hasText: 'Add refunds' }).waitFor({ state: 'detached' })
  await search.fill('nothing at all')
  await page.getByText('No matches.').waitFor()
  await search.fill('terminal')
  await page.locator('.hlist .hrow', { hasText: 'Started in another terminal' }).waitFor()
  await search.fill('refunds')
  await page.locator('.hlist .hrow', { hasText: 'Add refunds' }).click()
  await row('Add refunds').waitFor()
  await page.locator('#topline .path', { hasText: 'PayFlow' }).waitFor()
  await search.fill('')
})

test('the quick switcher finds a chat, a folder and an old chat', async () => {
  await page.locator('#terms').click()
  await page.keyboard.press('Control+Shift+K')
  const box = page.getByRole('textbox', { name: 'Find a chat, folder or old chat' })
  await box.fill('third')
  await page.keyboard.press('Enter')
  await page.locator('#topline .name', { hasText: 'third' }).waitFor()
  await page.keyboard.press('Control+Shift+K')
  await box.fill('parser')
  await page.locator('.res .hrow.on', { hasText: 'History' }).waitFor()
  await page.keyboard.press('Enter')
  await row('Tidy the parser').waitFor()
  await page.keyboard.press('Control+Shift+K')
  await box.fill('2048')
  await page.locator('.res .hrow', { hasText: 'Folder' }).first().waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.scrim').waitFor({ state: 'detached' })
})

test('the quick switcher goes between folders: back with Enter, and to the chat last used in one', async () => {
  const at = (id) => page.waitForFunction((i) => window.__test.view().current === i, id)
  const all = await chats()
  const [first, second] = all.filter((c) => c.folder === folder('Nakama'))
  assert.ok(first && second, 'two chats in Nakama')
  const open = (id) => page.locator(`#topline .tab[data-chat="${id}"] .open`).click()
  await row('hello there').locator('.open').click()
  const hello = await current()
  await page.keyboard.press('Control+Shift+K')
  const box = page.getByRole('textbox', { name: 'Find a chat, folder or old chat' })
  await box.fill('nakama')
  await page.locator('.res .hrow', { hasText: 'Folder' }).first().click()
  await page.waitForFunction((f) => window.__test.view().core.chats.find((c) => c.id === window.__test.view().current)?.folder === f, folder('Nakama'))
  await open(second.id)
  await open(first.id)
  await at(first.id)
  await row('hello there').locator('.open').click()
  await at(hello)

  // There and back, from the button and from the key.
  await page.locator('#side .goto').click()
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Find a chat, folder or old chat')
  await page.keyboard.press('Enter')
  await at(first.id)

  await page.keyboard.press('Control+Shift+K')
  await page.keyboard.press('Enter')
  await at(hello)
  const count = (await chats()).length
  await page.keyboard.press('Control+Shift+K')
  await box.fill('nakama')
  await page.locator('.res .hrow', { hasText: 'Folder' }).first().click()
  await at(first.id)
  assert.equal((await chats()).length, count, 'no new shell')
})

test('keys the app does not use reach the shell', async () => {
  const sent = async () => (await calls()).filter((c) => c.method === 'input').map((c) => c.data).join('')
  const before = (await sent()).length
  for (const key of ['Control+K', 'Control+B', 'Control+W', 'Control+N', 'Control+R', 'Control+ArrowLeft', 'Control+ArrowRight', 'Control+Delete', 'Control+Backspace', 'Control+H', 'Backspace', 'Enter', 'Shift+Enter', 'Escape', 'F5']) await page.keyboard.press(key)
  const got = await waitFor(async () => {
    const all = (await sent()).slice(before)
    return all.includes('\x1b[15~') && all
  }, 'the keys')
  assert.equal(got, '\x0b\x02\x17\x0e\x12\x1b[1;5D\x1b[1;5C\x1b[3;5~\x17\x08\x7f\r\n\x1b\x1b[15~')
  await page.keyboard.press('Control+C')
})

test('tabs show the chats of this folder: switch, add, move and close', async () => {
  const tab = (id) => page.locator(`#topline .tab[data-chat="${id}"]`)
  const tabs = () => page.locator('#topline .tab').evaluateAll((all) => all.map((e) => Number(e.dataset.chat)))
  const text = (selector) => page.locator(selector).evaluateAll((all) => all.map((e) => e.textContent))
  const start = await current()
  const listed = async () => (await chats()).filter((c) => c.folder === folder('Nakama')).sort((a, b) => a.order - b.order).map((c) => c.id)
  const before = await listed()
  assert.ok(before.length >= 2 && before.length < (await chats()).length, 'other folders have chats too')
  assert.deepEqual(await tabs(), before)

  await tab(before[0]).locator('.open').click()
  assert.equal(await current(), before[0])

  // Even beside an untouched shell, + makes another one, and the two are told apart.
  await page.locator('#topline').getByRole('button', { name: 'New chat in Nakama' }).click()
  await waitFor(async () => (await tabs()).length === before.length + 1, 'a new tab')
  const added = (await tabs()).at(-1)
  await page.waitForFunction((id) => window.__test.view().current === id, added)
  assert.ok((await text('#topline .tab .open')).includes('Shell2'))
  assert.ok((await text('#side .row .open')).some((t) => t.startsWith('Shell2')))

  await tab(added).dragTo(tab(before[0]))
  const moved = [added, ...before]
  await waitFor(async () => (await listed()).join() === moved.join(), 'the new order in the core')
  assert.deepEqual(await tabs(), moved)
  assert.equal(await tab(added).locator('.num').textContent(), '2', 'a moved tab keeps its number')

  await page.locator('#terms').click()
  await page.keyboard.press('Control+2')
  await page.waitForFunction((id) => window.__test.view().current === id, moved[1])
  await page.keyboard.press('Control+9')
  assert.equal(await current(), moved[1])
  // Round the folder and back, never out of it.
  for (let i = 1; i <= moved.length; i++) {
    await page.keyboard.press('Control+Tab')
    await page.waitForFunction((id) => window.__test.view().current === id, moved[(1 + i) % moved.length])
  }
  await page.keyboard.press('Control+PageDown')
  await page.waitForFunction((id) => window.__test.view().current === id, moved[2 % moved.length])
  await page.keyboard.press('Control+PageUp')
  await page.waitForFunction((id) => window.__test.view().current === id, moved[1])
  await page.keyboard.press('Control+PageUp')
  await page.waitForFunction((id) => window.__test.view().current === id, moved[0])
  await page.keyboard.press('Control+PageDown')
  await page.waitForFunction((id) => window.__test.view().current === id, moved[1])

  await tab(added).hover()
  await tab(added).getByRole('button', { name: 'Close Shell 2' }).click()
  await waitFor(async () => (await tabs()).join() === before.join(), 'the tab to go')
  await tab(start).locator('.open').click()
})

test('closing a chat where something runs asks first, and a key brings a closed chat back', async () => {
  await newChat()
  await run('server')
  await onScreen(page, 'server: ran')
  const id = await current()
  const count = (await chats()).length
  await core.request('test.patch', { chat: id, patch: { running: true } })
  await page.keyboard.press('Control+Shift+W')
  await page.getByRole('heading', { name: 'Close server?' }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.scrim').waitFor({ state: 'detached' })
  assert.equal((await chats()).length, count)
  await page.keyboard.press('Control+Shift+W')
  await page.locator('.dialog').getByRole('button', { name: 'Close chat' }).click()
  await waitFor(async () => (await chats()).length === count - 1, 'the chat to close')
  await page.keyboard.press('Control+Shift+T')
  await waitFor(async () => (await chats()).length === count, 'the chat to come back')
  assert.equal((await chats()).at(-1).title, 'server')
  await page.keyboard.press('Control+Shift+W')
  await waitFor(async () => (await chats()).length === count - 1, 'the chat to close again')
})

test('text is found in the chat on screen', async () => {
  await newChat()
  for (const word of ['apple', 'pear', 'apple']) await run(`${word} pie`)
  // Output that comes in after the search would leave it at an earlier match.
  await page.waitForFunction(() => /(apple: ran[^]*){2}\$\s*$/.test(window.__test.screen()))
  await page.keyboard.press('Control+Shift+F')
  const box = page.getByRole('textbox', { name: 'Find in this chat' })
  await box.fill('apple')
  // Typed and answered, twice.
  await page.locator('.find .count', { hasText: '4 of 4' }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.find .count', { hasText: '3 of 4' }).waitFor()
  await page.keyboard.press('Shift+Enter')
  await page.locator('.find .count', { hasText: '4 of 4' }).waitFor()
  await box.fill('banana')
  await page.locator('.find .count', { hasText: 'None' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.find').waitFor({ state: 'detached' })
  await run('after')
  await onScreen(page, 'after: ran')
})

test('the text size changes by key and from Settings, and is remembered', async () => {
  const size = () => page.evaluate(() => window.__test.terminal().options.fontSize)
  const columns = (await page.evaluate(() => window.__test.size())).cols
  await page.keyboard.press('Control+=')
  await page.keyboard.press('Control+=')
  assert.equal(await size(), 16)
  await waitFor(async () => (await page.evaluate(() => window.__test.size())).cols < columns, 'fewer columns')
  await page.keyboard.press('Control+-')
  assert.equal(await size(), 15)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('prefs')).fontSize), 15)
  await page.keyboard.press('Control+,')
  await page.getByRole('button', { name: 'Text size 15' }).click()
  assert.equal(await size(), 14)
  await page.keyboard.press('Escape')
})

test('Settings: the main folder, notifications and the letters of the keys', async () => {
  await page.locator('#titlebar').getByRole('button', { name: 'Settings' }).click()
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, folder('PayFlow'))
  await page.getByRole('button', { name: 'Choose…' }).click()
  await waitFor(async () => (await core.request('state.get')).mainFolder === folder('PayFlow'), 'the new main folder')
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.getByRole('switch', { name: 'Notifications' }).click()
  const saved = () => JSON.parse(readFileSync(join(sb.profile, 'prefs.json'), 'utf8'))
  await waitFor(() => saved().notifications === false, 'notifications off')
  await page.getByRole('switch', { name: 'Notifications' }).click()
  await waitFor(() => saved().notifications === true, 'notifications on')
  const change = page.getByRole('button', { name: /Change the key for Show or hide the sidebar/ })
  await change.click()
  await page.keyboard.press('j')
  await page.getByRole('button', { name: /sidebar, now Ctrl\+Shift\+J/ }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+J')
  await page.locator('#side').waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+Shift+J')
  await page.locator('#side').waitFor()
  await page.keyboard.press('Control+,')
  await change.click()
  await page.keyboard.press('b')
  await page.keyboard.press('Escape')
})

test('Settings: keeping the computer awake, and saying once when it cannot', async () => {
  await page.keyboard.press('Control+,')
  const pick = (name) => page.getByRole('group', { name: 'Keep the computer awake' }).getByRole('button', { name })
  await page.getByRole('button', { name: 'Never', pressed: true }).waitFor()
  await pick('While agents work').click()
  await waitFor(async () => (await core.request('state.get')).awake.mode === 'working', 'the choice')
  await page.getByRole('button', { name: 'While agents work', pressed: true }).waitFor()
  await core.request('test.awake', { problem: 'systemd-inhibit was not found' })
  await page.locator('.toast', { hasText: 'Skanda cannot keep the computer awake: systemd-inhibit was not found.' }).waitFor()
  await page.getByText('This did not work: systemd-inhibit was not found.').waitFor()
  await page.locator('.toast').waitFor({ state: 'detached' })
  await core.request('test.awake', { problem: 'systemd-inhibit stopped' })
  await page.getByText('This did not work: systemd-inhibit stopped.').waitFor()
  assert.equal(await page.locator('.toast').count(), 0)
  await pick('Never').click()
  await page.getByRole('button', { name: 'Never', pressed: true }).waitFor()
  await page.keyboard.press('Escape')
})

test('a folder is copied or opened from the right click menu', async () => {
  await page.locator('#topline .tab.sel').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy path' }).click()
  await waitFor(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())) === sb.main, 'the path on the clipboard')
  await head(folder('PayFlow')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open in VS Code' }).click()
  await head(folder('PayFlow')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open in file manager' }).click()
  await waitFor(async () => (await recorded()).folders.length === 2, 'two folders opened')
  assert.deepEqual((await recorded()).folders, [[folder('PayFlow'), 'code'], [folder('PayFlow'), null]])
})

test('an old chat is found by a command that ran in it', async () => {
  await core.request('test.history', { items: [{ folder: sb.main, title: 'Database', commands: ['npm run migrate'] }] })
  const search = page.getByRole('textbox', { name: 'Search history' })
  await search.fill('migrate')
  await page.locator('.hlist .hrow', { hasText: 'Database' }).locator('code', { hasText: 'npm run migrate' }).waitFor()
  await search.fill('')
})

test('switching with Ctrl+Tab, resizing and hiding the sidebar', async () => {
  const first = await current()
  await page.keyboard.press('Control+Tab')
  await page.waitForFunction((f) => window.__test.view().current !== f, first)
  await page.keyboard.press('Control+Shift+Tab')
  await page.waitForFunction((f) => window.__test.view().current === f, first)
  const wide = () => page.evaluate(() => window.__test.size().cols)
  const cols = await wide()
  const grip = await page.locator('#grip').boundingBox()
  await page.mouse.move(grip.x + 4, 400)
  await page.mouse.down()
  await page.mouse.move(380, 400, { steps: 5 })
  await page.mouse.up()
  await page.waitForFunction((c) => window.__test.size().cols < c, cols)
  await page.keyboard.press('Control+Shift+B')
  await page.locator('#side').waitFor({ state: 'hidden' })
  await page.waitForFunction((c) => window.__test.size().cols > c, cols)
  const size = await page.evaluate(() => window.__test.size())
  const id = await current()
  await waitFor(async () => (await chats()).find((c) => c.id === id).size.join() === `${size.cols},${size.rows}`, 'the new size')
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await page.locator('#side').waitFor()
})

test('only the four most recent terminals stay alive, and the others are replayed', async () => {
  const ids = (await chats()).map((c) => c.id)
  assert.ok(ids.length >= 5, 'needs five chats')
  for (const id of ids) {
    const title = (await chats()).find((c) => c.id === id).title
    await page.keyboard.press('Control+Shift+K')
    await page.getByRole('textbox', { name: 'Find a chat, folder or old chat' }).fill(title)
    await page.locator('.res .hrow.on', { hasText: 'Chat' }).waitFor()
    await page.keyboard.press('Enter')
  }
  await waitFor(async () => (await chats()).filter((c) => c.viewers > 0).length === 4, 'four attached')
  await row('hello there').locator('.open').click()
  await onScreen(page, 'hello: ran')
  assert.equal((await page.evaluate(() => window.__test.report())).alive.length, 4)
})

test('needs-you shows a mark and sends one notification when the window is not in front', async () => {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].isFocused = () => false
  })
  const id = (await chats()).find((c) => c.title === 'third').id
  await core.request('test.patch', { chat: id, patch: { agent: 'claude', status: 'working' } })
  await row('third').locator('.mark.working').waitFor()
  await core.request('test.patch', { chat: id, patch: { status: 'needs_you' } })
  await row('third').locator('.mark.needs').waitFor()
  await core.request('test.patch', { chat: id, patch: { status: 'needs_you' } })
  await waitFor(async () => (await recorded()).notifications.length === 1, 'the notification')
  assert.equal((await recorded()).notifications[0].title, 'third needs you')
})

test('an agent asks to use tools: allowed in its chat, asked again from Settings, and switched off', async () => {
  const all = await chats()
  const { id } = all.find((c) => c.title === 'third')
  const other = all.find((c) => c.id !== id).id
  const question = page.getByRole('alertdialog', { name: 'An agent asks' })
  const permits = async () => (await calls()).filter((c) => c.method === 'tools.permit').map((c) => c.params)
  await row('third').click()
  await core.request('test.ask', { chat: id })
  await question.waitFor()
  // What is typed meanwhile goes to the terminal, and answers nothing.
  await run('cd .')
  await onScreen(page, 'cd .')
  assert.deepEqual(await permits(), [])
  await question.getByRole('button', { name: 'Allow for this chat' }).click()
  await question.waitFor({ state: 'detached' })
  assert.deepEqual(await permits(), [{ chat: id, group: 'chats', answer: 'allow' }])
  // One in a chat that is not on screen waits there.
  await core.request('test.ask', { chat: other })
  await waitFor(() => page.evaluate(() => window.__test.view().core.tools.asks.length === 1), 'the question')
  assert.equal(await question.count(), 0)
  await core.request('tools.permit', { chat: other, group: 'chats', answer: 'ask' })

  await page.keyboard.press('Control+,')
  await page.getByRole('button', { name: 'Ask again in third' }).click()
  await page.getByRole('button', { name: 'Ask again in third' }).waitFor({ state: 'detached' })
  await page.getByRole('switch', { name: 'See your chats' }).click()
  await page.getByRole('switch', { name: 'See your chats', checked: false }).waitFor()
  assert.deepEqual((await calls()).findLast((c) => c.method === 'tools.switch').params, { group: 'chats', on: false })
  await page.keyboard.press('Escape')
})

test('accounts: added, signed in to, chosen, renamed and taken off the list in Settings', async () => {
  const before = await current()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const accounts = async () => (await core.request('state.get')).accounts
  const last = async (method) => (await calls()).findLast((c) => c.method === method)?.params
  const add = async (name, agent) => {
    await page.keyboard.press('Control+,')
    await settings.getByRole('button', { name: 'Add an account' }).click()
    await page.keyboard.type(name)
    await settings.getByLabel('Agent', { exact: true }).selectOption(agent)
    await page.keyboard.press('Enter')
    await settings.waitFor({ state: 'detached' })
  }
  await page.keyboard.press('Control+,')
  await settings.getByText('You are responsible').waitFor()
  assert.equal(await settings.getByLabel('Claude Code in new chats').count(), 0)
  await page.keyboard.press('Escape')

  // A chat opens in which the agent asks for the sign-in, and it says which account it has.
  await add('Work', 'claude')
  const [work] = (await accounts()).list
  await page.waitForFunction((b) => window.__test.view().current !== b, before)
  const opened = await current()
  await page.locator('#topline .acct', { hasText: 'Work' }).waitFor()
  assert.equal((await last('account.open')).id, work.id)
  await add('Client', 'codex')
  await waitFor(async () => (await accounts()).list.length === 2, 'the second account')
  const second = await current()

  await page.keyboard.press('Control+,')
  const choose = settings.getByLabel('Claude Code in new chats')
  assert.equal(await choose.inputValue(), '')
  assert.deepEqual(await choose.locator('option').allTextContents(), ['Your normal account', 'Work'])
  await choose.selectOption('Work')
  await waitFor(async () => (await accounts()).chosen.claude === work.id, 'the choice')
  assert.equal((await accounts()).chosen.codex, '')

  await settings.getByRole('button', { name: 'Rename Work' }).click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Office')
  await page.keyboard.press('Enter')
  await settings.getByRole('button', { name: 'Rename Office' }).waitFor()
  // The keyboard stays in the row.
  await page.waitForFunction(() => document.activeElement?.closest('[data-account]'))

  const auto = settings.getByRole('switch', { name: 'Change account after a usage limit' })
  assert.equal(await auto.getAttribute('aria-checked'), 'false')
  await auto.click()
  await settings.getByRole('switch', { name: 'Change account after a usage limit', checked: true }).waitFor()
  await auto.click()
  await settings.getByRole('switch', { name: 'Change account after a usage limit', checked: false }).waitFor()

  // It asks first, and says what is deleted and where the rest stays.
  await settings.getByRole('button', { name: 'Remove Office' }).click()
  const ask = settings.getByRole('group', { name: 'Remove account' })
  const words = await ask.innerText()
  assert.ok(words.includes('Nothing is deleted') && words.includes(work.id), words)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await last('account.remove'), undefined)
  await settings.getByRole('button', { name: 'Remove Office' }).click()
  await ask.getByRole('button', { name: 'Remove' }).click()
  await settings.getByRole('button', { name: 'Remove Office' }).waitFor({ state: 'detached' })
  assert.deepEqual(await last('account.remove'), { id: work.id })
  assert.equal((await accounts()).chosen.claude, '')

  // An older core has none of this.
  const now = await accounts()
  await core.request('test.emit', { event: 'accounts.updated', data: {} })
  await settings.getByText('Restart the computer to use several accounts').waitFor()
  await core.request('test.emit', { event: 'accounts.updated', data: { accounts: now } })
  await settings.getByRole('button', { name: 'Remove Client' }).waitFor()
  await page.keyboard.press('Escape')
  for (const chat of [opened, second]) await core.request('chat.close', { chat, force: true })
  await row('third').click()
})

test('after a limit another account is offered, and one chat can have its own', async () => {
  const { id: work } = await core.request('account.add', { agent: 'claude', name: 'Work' })
  const { id } = (await chats()).find((c) => c.title === 'third')
  const other = (await chats()).find((c) => c.id !== id && !c.agent).id
  const was = (await chats()).filter((c) => c.id === id || c.id === other)
  const question = page.getByRole('alertdialog', { name: 'A limit was reached' })
  const last = async () => (await calls()).findLast((c) => c.method === 'chat.setAccount')?.params
  const hit = (chat) => core.request('test.patch', { chat, patch: { agent: 'claude', limited: true, account: '' } })
  await row('third').click()
  await hit(other)
  await hit(id)
  await question.getByText('with your normal account').waitFor()
  // What is typed goes to the terminal, and answers nothing.
  await run('cd .')
  await onScreen(page, 'cd .')
  assert.equal(await last(), undefined)
  await question.getByRole('button', { name: 'Stay' }).click()
  await question.waitFor({ state: 'detached' })
  // The next limit asks again.
  await core.request('test.patch', { chat: id, patch: { limited: false } })
  await hit(id)
  await question.getByRole('button', { name: 'Use Work' }).click()
  await question.waitFor({ state: 'detached' })
  assert.deepEqual(await last(), { chat: id, agent: 'claude', account: work, resume: true })
  await page.locator('#topline .acct', { hasText: 'Work' }).waitFor()

  await row('third').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Account…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Account of this chat' })
  assert.equal(await dialog.getByLabel('Account for Claude Code').inputValue(), work)
  await dialog.getByLabel('Account for Claude Code').selectOption('')
  await dialog.getByRole('button', { name: 'From the next start' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(await last(), { chat: id, agent: 'claude', account: '' })
  // The agent that runs keeps its account.
  await page.locator('#topline .acct', { hasText: 'Work' }).waitFor()

  await core.request('test.emit', { event: 'account.switched', data: { chat: id, account: '' } })
  const said = page.getByText('third hit a usage limit. It goes on with your normal account.')
  await said.waitFor()
  await said.waitFor({ state: 'detached' })
  for (const { id, agent } of was) await core.request('test.patch', { chat: id, patch: { agent, limited: false, account: null, accounts: {} } })
  for (const a of (await core.request('state.get')).accounts.list) await core.request('account.remove', { id: a.id })
})

test('the window offers to ask, carries out a tool and says why one failed', async () => {
  assert.deepEqual((await calls()).find((c) => c.method === 'tools.offer').params, { groups: ['browser'] })
  await app.evaluate(() => {
    globalThis.carriers.stand = async (tool, args) => {
      if (tool === 'bad') throw new Error('It broke.')
      return [{ type: 'text', text: `${tool} ${args.a}` }]
    }
  })
  const call = { chat: 1, arguments: { a: 2 } }
  for (const [n, group, tool] of [[1, 'stand', 'good'], [2, 'stand', 'bad'], [3, 'toString', 'x']]) {
    await core.request('test.emit', { event: 'tool.call', data: { ...call, call: n, group, tool } })
  }
  const answers = async () => (await calls()).filter((c) => c.method === 'tool.answer').map((c) => c.params).sort((a, b) => a.call - b.call)
  await waitFor(async () => (await answers()).length === 3, 'the answers')
  assert.deepEqual(await answers(), [
    { call: 1, content: [{ type: 'text', text: 'good 2' }] },
    { call: 2, error: 'It broke.' },
    { call: 3, error: 'This window does not have that tool.' },
  ])
})

test('a chat that keeps the processor busy shows how much, also when its folder is folded', async () => {
  const { id, folder: path } = (await chats()).find((c) => c.title === 'third')
  const load = row('third').locator('.load')
  assert.equal(await load.count(), 0)
  await core.request('test.patch', { chat: id, patch: { load: 60 } })
  await load.waitFor()
  assert.equal(await load.innerText(), '60%')
  assert.equal(await load.locator('i.on').count(), 2)
  await head(path).locator('.fname').click()
  await head(path).locator('.load', { hasText: '60%' }).waitFor()
  await head(path).locator('.fname').click()
  await core.request('test.patch', { chat: id, patch: { load: null } })
  await load.waitFor({ state: 'detached' })
})

test('closing the window asks while an agent works; cancel keeps it open', async () => {
  await page.getByRole('button', { name: 'Close window' }).click()
  await page.getByRole('dialog', { name: 'Close window' }).waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal(app.windows().length, 1)
})

test('a finished copy offers Keep changes and Discard', async () => {
  const id = (await chats()).find((c) => c.title === 'third').id
  const copy = { ready: true, filesChanged: 3 }
  await core.request('test.patch', { chat: id, patch: { status: 'finished', copy } })
  await row('third').locator('.mark.ready').waitFor()
  await waitFor(async () => (await recorded()).notifications.length === 2, 'the second notification')
  await row('third').locator('.open').click()
  await page.getByText('3 files changed').waitFor()
  await page.getByRole('button', { name: 'separate copy' }).click()
  await page.getByRole('dialog', { name: 'Separate copy details' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Keep changes' }).click()
  await page.getByText('3 files changed').waitFor({ state: 'detached' })
  assert.ok((await calls()).some((c) => c.method === 'copy.keep' && c.params.chat === id))

  await core.request('test.patch', { chat: id, patch: { status: 'finished', copy } })
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await page.getByRole('dialog', { name: 'Discard changes' }).waitFor()
  assert.ok(!(await calls()).some((c) => c.method === 'copy.discard'), 'nothing before the second yes')
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await page.getByText('3 files changed').waitFor({ state: 'detached' })
  assert.ok((await calls()).some((c) => c.method === 'copy.discard' && c.params.chat === id))
})

test('files changed on both sides are named, and kept only after a second yes', async () => {
  const id = (await chats()).find((c) => c.title === 'third').id
  await core.request('test.patch', { chat: id, patch: { status: 'finished', copy: { ready: true, filesChanged: 3 }, clash: ['src/app.ts', 'a b.png'] } })
  await page.getByRole('button', { name: 'Keep changes' }).click()
  const dialog = page.getByRole('dialog', { name: 'Changes that clash' })
  await dialog.getByText('2 files were also changed in').waitFor()
  await dialog.getByText('src/app.ts').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByText('3 files changed').waitFor()
  await page.getByRole('button', { name: 'Keep changes' }).click()
  await dialog.getByRole('button', { name: 'Keep both versions' }).click()
  await page.getByText('3 files changed').waitFor({ state: 'detached' })
  assert.deepEqual((await calls()).filter((c) => c.method === 'copy.keep').at(-1).params, { chat: id, mark: true })
})

test('an agent that has finished stays marked until its chat is looked at', async () => {
  const third = async () => (await chats()).find((c) => c.title === 'third')
  const { id } = await third()
  await row('hello there').locator('.open').click()
  await core.request('test.patch', { chat: id, patch: { status: 'finished' } })
  await row('third').locator('.mark.ready').waitFor()
  assert.equal((await third()).status, 'finished')
  await row('third').locator('.open').click()
  await waitFor(async () => (await third()).status === 'idle', 'the chat to count as seen')
})

test('the pull request of the chat shows its checks, each by its own sign and words', async () => {
  await newChat()
  const id = await current()
  const tag = page.locator('#topline .pulltag')
  const gets = async () => (await calls()).filter((c) => c.method === 'pull.get' && c.params.chat === id)
  // Asked for, and nothing there: no mark and no word about it.
  await waitFor(async () => (await gets()).length > 0, 'a look')
  assert.equal(await tag.count(), 0)
  assert.equal(await page.locator('.toast').count(), 0)

  const url = 'https://github.com/o/r/pull/35'
  const pull = (state, extra = {}) => ({
    folder: sb.main, number: 35, title: 'Save commands', url, branch: 'quick-commands', state: 'open', review: null,
    checks: [{ name: 'CI / fmt', state: 'passed' }, { name: 'CI / core', state }], ...extra,
  })
  const signs = []
  for (const [state, words] of [['passed', 'Checks passed'], ['running', 'Checks running'], ['failed', 'Checks failed']]) {
    await core.request('test.patch', { chat: id, patch: { pull: pull(state) } })
    await tag.filter({ hasText: words }).waitFor()
    assert.match(await tag.textContent(), /^PR #35/)
    signs.push(await tag.locator(`.check.${state} path`).getAttribute('d'))
  }
  assert.equal(new Set(signs).size, 3, 'told apart without colour')
  // One line, and the branch only in the details.
  const [line, box] = [await page.locator('#topline').boundingBox(), await tag.boundingBox()]
  assert.equal(line.height, 48)
  assert.ok(box.height < 28 && box.y >= line.y && box.y + box.height <= line.y + line.height, JSON.stringify(box))
  assert.ok(!(await page.locator('#topline').textContent()).includes('quick-commands'))
  await core.request('test.patch', { chat: id, patch: { pull: pull('passed', { state: 'draft', review: 'changes_requested' }) } })
  await tag.filter({ hasText: 'Draft · Checks passed · Changes asked' }).waitFor()
  await core.request('test.patch', { chat: id, patch: { pull: pull('failed', { state: 'merged' }) } })
  await tag.filter({ hasText: /^PR #35Merged$/ }).waitFor()

  await core.request('test.patch', { chat: id, patch: { pull: pull('failed', { review: 'approved' }) } })
  await tag.filter({ hasText: 'Approved' }).click()
  const details = page.getByRole('dialog', { name: 'Pull request' })
  await details.getByText('quick-commands').waitFor()
  assert.deepEqual(await details.getByRole('listitem').allTextContents(), ['CI / fmtpassed', 'CI / corefailed'])
  await details.getByRole('button', { name: 'Open in browser' }).click()
  await waitFor(async () => (await recorded()).links.includes(url), 'the pull request in the browser')
  await app.evaluate(() => globalThis.recorded.links.splice(0))
})

test('failed checks go to the agent only after the user has seen the whole text', async () => {
  const id = await current()
  const text = `These checks of pull request #35 failed: CI / core.\n\n${Array.from({ length: 200 }, (_, i) => `core line ${i + 1}`).join('\n')}`
  const note = 'There is no log to read for cover: it is not a run of GitHub Actions.'
  const sends = async () => (await calls()).filter((c) => c.method === 'pull.send').map((c) => c.params)
  const box = page.getByRole('dialog', { name: 'Failed checks' })
  const send = box.getByRole('button', { name: 'Send to the agent' })
  const ask = async () => {
    await page.locator('#topline .pulltag').click()
    await page.getByRole('button', { name: 'Send failed checks…' }).click()
  }

  // Without an agent the text shows, and cannot go anywhere: a shell would run it.
  await core.request('test.patch', { chat: id, patch: { failures: { number: 35, text, notes: [note] } } })
  await ask()
  await box.getByText(note).waitFor()
  assert.equal(await box.getByRole('textbox').inputValue(), text, 'the whole text')
  assert.equal(await send.isDisabled(), true)
  await box.getByText('No agent runs in this chat').waitFor()
  await page.keyboard.press('Escape')
  await box.waitFor({ state: 'detached' })

  await core.request('test.patch', { chat: id, patch: { agent: 'claude', status: 'needs_you' } })
  await ask()
  await box.getByText('The agent is asking something').waitFor()
  assert.equal(await send.isDisabled(), true)
  await box.getByRole('button', { name: 'Cancel' }).click()
  assert.deepEqual(await sends(), [], 'nothing reaches an agent unseen')

  await core.request('test.patch', { chat: id, patch: { status: 'idle' } })
  await ask()
  await send.click()
  await box.waitFor({ state: 'detached' })
  await waitFor(async () => (await sends()).length > 0, 'the message')
  assert.deepEqual(await sends(), [{ chat: id, text }], 'one message, as shown')
  await onScreen(page, 'core line 200')

  // A run that still goes on gives no log: said in words, with nothing to send.
  const still = 'GitHub gave no log of CI / core. It gives none while other jobs of the same run still go on.'
  await core.request('test.patch', { chat: id, patch: { failures: { number: 35, text: null, notes: [still] } } })
  await ask()
  await box.getByText(still).waitFor()
  assert.equal(await box.getByRole('textbox').count(), 0)
  assert.equal(await send.count(), 0)
  await box.getByRole('button', { name: 'Close' }).click()
})

test('GitHub is looked at when an agent stops, and never while the window is hidden', async () => {
  const id = await current()
  const gets = async () => (await calls()).filter((c) => c.method === 'pull.get')
  const stops = async () => (await gets()).filter((c) => c.params.stopped)
  const stop = async () => {
    await core.request('test.patch', { chat: id, patch: { status: 'working' } })
    await page.locator('#topline .tab.sel .mark.working').waitFor()
    await core.request('test.patch', { chat: id, patch: { status: 'finished' } })
  }
  const before = (await stops()).length
  await stop()
  await waitFor(async () => (await stops()).length === before + 1, 'one look for the stop')
  await page.waitForTimeout(600)
  assert.equal((await stops()).length, before + 1, 'only one')
  assert.ok((await gets()).every((c) => c.params.stopped || Object.keys(c.params).join() === 'chat'))

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  await page.waitForTimeout(300)
  const hidden = (await gets()).length
  await stop()
  await page.waitForTimeout(1000)
  assert.equal((await gets()).length, hidden, 'nothing while hidden')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await resize(app, 1440, 900)
  // The stop that came meanwhile is looked at now.
  await waitFor(async () => (await stops()).length === before + 2, 'the look that was owed')

  await core.request('test.patch', { chat: id, patch: { pull: null, failures: null, agent: null, status: 'shell' } })
  await page.locator('#topline .pulltag').waitFor({ state: 'detached' })
  await core.request('chat.close', { chat: id, force: true })
})

test('several pasted lines ask first unless the program wants pastes marked', async () => {
  await row('hello there').locator('.open').click()
  await app.evaluate(({ clipboard }) => clipboard.writeText('one\ntwo\x1b\n'))
  const sent = async () => (await calls()).filter((c) => c.method === 'input').map((c) => c.data).join('')
  const before = (await sent()).length
  await page.keyboard.press('Control+Shift+V')
  await page.getByRole('dialog', { name: 'Paste several lines' }).waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  assert.equal((await sent()).length, before)
  await run('paste-on')
  // The word is on screen as soon as it is typed; wait for what the program then asks for.
  await page.waitForFunction(() => window.__test.terminal().modes.bracketedPasteMode)
  const then = (await sent()).length
  await page.keyboard.press('Control+Shift+V')
  await waitFor(async () => (await sent()).slice(then).includes('\x1b[201~'), 'the bracketed paste')
  assert.equal((await sent()).slice(then), '\x1b[200~one\rtwo\r\x1b[201~')
  await page.keyboard.press('Control+C')
})

test('dropped files are typed as quoted paths, and nothing runs', async () => {
  const names = ["a b's.txt", 'second $HOME.txt', 'evil\nrm x.txt']
  const [quoted, second, evil] = names.map((name) => {
    writeFileSync(join(sb.main, name), '')
    return join(sb.main, name)
  })
  const sent = async () => (await calls()).filter((c) => c.method === 'input').map((c) => c.data).join('')
  const term = page.locator('.term:not([hidden])')
  let before = (await sent()).length

  const drag = await dragFiles(page, term, [quoted, second])
  await page.locator('.term.dropping').waitFor()
  await drag.drop()
  // This chat asked for pastes to be marked, two tests up.
  const typed = `\x1b[200~'${sb.main}/a b'\\''s.txt' '${sb.main}/second $HOME.txt' \x1b[201~`
  await waitFor(async () => (await sent()).slice(before) === typed, 'the two paths, in order')
  assert.equal(await page.locator('.term.dropping').count(), 0)
  await page.keyboard.press('Control+C')

  before = (await sent()).length
  await (await dragFiles(page, term, [quoted, evil])).drop()
  await page.locator('.toast', { hasText: 'Nothing was typed' }).waitFor()
  // A tab carries no file. The key after it is the only thing that reaches the shell.
  await page.locator('#topline .tab.sel').dragTo(term)
  // Dragging the tab took the keys from the terminal.
  await page.evaluate(() => window.__test.terminal().focus())
  await page.keyboard.type('z')
  await waitFor(async () => (await sent()).length > before, 'the key')
  assert.equal((await sent()).slice(before), 'z')
  await page.keyboard.press('Control+C')
})

test('a program in the chat on screen may copy, until the switch is off, and never read', async () => {
  const id = await current()
  const other = (await page.evaluate(() => window.__test.report().alive)).find((c) => c !== id)
  const print = (chat, text) => core.request('test.print', { chat, text })
  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())
  const own = () => app.evaluate(({ clipboard }) => clipboard.writeText('mine'))
  const sent = async () => (await calls()).filter((c) => c.method === 'input').map((c) => c.data).join('')
  const copy = '\x1b]52;c;aGk=\x07'
  await own()
  await print(id, copy)
  await waitFor(async () => (await clipboard()) === 'hi', 'the copy')
  await page.locator('.toast', { hasText: 'A program copied text to the clipboard.' }).waitFor()

  // A question gets no answer: the key typed after it is all that reaches the shell.
  await page.evaluate(() => window.__test.terminal().focus())
  const before = (await sent()).length
  await print(id, '\x1b]52;c;?\x07asked\r\n')
  await onScreen(page, 'asked')
  await page.keyboard.type('z')
  await waitFor(async () => (await sent()).length > before, 'the key')
  assert.equal((await sent()).slice(before), 'z')
  await page.keyboard.press('Control+C')

  // A chat that is not on screen. Its output is read before that of the chat printed to after it.
  await own()
  await print(other, copy)
  await print(id, 'after-hidden\r\n')
  await onScreen(page, 'after-hidden')
  assert.equal(await clipboard(), 'mine')

  await page.keyboard.press('Control+,')
  const may = page.getByRole('switch', { name: 'Copying by programs' })
  assert.equal(await may.getAttribute('aria-checked'), 'true')
  await may.click()
  await page.keyboard.press('Escape')
  await print(id, `${copy}after-off\r\n`)
  await onScreen(page, 'after-off')
  assert.equal(await clipboard(), 'mine')
  // Left off: a later test finds it so in the next window.
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('prefs')).programsCopy), false)
})

test('links open only with Ctrl, and only web links', async () => {
  const id = await current()
  await core.request('test.print', { chat: id, text: '\x1bcsee https://example.com/page now\r\n\x1b]8;;file:///etc/passwd\x07a file\x1b]8;;\x07\r\n' })
  await onScreen(page, 'see https')
  const cell = (col, line) =>
    page.evaluate(
      ([c, l]) => {
        const term = window.__test.terminal()
        const box = term.element.querySelector('.xterm-screen').getBoundingClientRect()
        return { x: box.x + ((c + 0.5) * box.width) / term.cols, y: box.y + ((l + 0.5) * box.height) / term.rows }
      },
      [col, line],
    )
  const link = await cell(10, 0)
  await page.mouse.move(link.x, link.y)
  await page.mouse.click(link.x, link.y)
  assert.deepEqual((await recorded()).links, [])
  await page.keyboard.down('Control')
  await page.mouse.click(link.x, link.y)
  const file = await cell(2, 1)
  await page.mouse.move(file.x, file.y)
  await page.mouse.click(file.x, file.y)
  await page.keyboard.up('Control')
  await waitFor(async () => (await recorded()).links.length > 0, 'the link')
  assert.deepEqual((await recorded()).links, ['https://example.com/page'])
})

test('selected text is copied, and programs that ask for the mouse get it', async () => {
  await core.request('test.print', { chat: await current(), text: '\x1bcpick-this-word\r\n' })
  await onScreen(page, 'pick-this-word')
  const spot = await page.evaluate(() => {
    const term = window.__test.terminal()
    const box = term.element.querySelector('.xterm-screen').getBoundingClientRect()
    return { x: box.x + (2.5 * box.width) / term.cols, y: box.y + (0.5 * box.height) / term.rows }
  })
  await page.mouse.dblclick(spot.x, spot.y)
  await page.keyboard.press('Control+Shift+C')
  await waitFor(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())) === 'pick-this-word', 'the copied word')

  await run('mouse-on')
  await page.waitForFunction(() => window.__test.terminal().modes.mouseTrackingMode !== 'none')
  const sent = async () => (await calls()).filter((c) => c.method === 'input').map((c) => c.data).join('')
  await page.mouse.click(spot.x, spot.y)
  await waitFor(async () => (await sent()).includes('\x1b[<0;3;1M'), 'the mouse report')
  await core.request('test.print', { chat: await current(), text: '\x1bc$ ' })
})

test('without WebGL the terminal carries on with the plain renderer', async () => {
  await page.evaluate(() => {
    for (const canvas of window.__test.terminal().element.querySelectorAll('canvas')) {
      canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
    }
  })
  // xterm waits a few seconds for the context to return before giving up on it.
  await page.waitForFunction(() => !window.__test.report().webgl, null, { timeout: 10000 })
  await run('still-here')
  await onScreen(page, 'still-here: ran')
  await page.locator('.term:not([hidden]) .xterm-rows', { hasText: 'still-here: ran' }).waitFor()
  // xterm says so itself; this one warning is what was asked for here.
  const said = errors.indexOf('warning: webgl context not restored; firing onContextLoss')
  assert.notEqual(said, -1)
  errors.splice(said, 1)
})

test('heavy output does not freeze the window', async () => {
  await core.request('test.print', { chat: await current(), text: '\x1bc$ ' })
  await run('flood 40')
  const worst = await page.evaluate(async () => {
    let worst = 0
    let last = performance.now()
    while (!window.__test.screen().includes('flood-done')) {
      await new Promise((done) => setTimeout(done, 10))
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
      if (now > 1e7) break
    }
    return worst
  })
  assert.ok(worst < 500, `the page stalled for ${worst} ms`)
  await page.waitForFunction(() => window.__test.report().owed === 0)
})

/** Moves the keyboard to the control of this name, as a person would with Tab. */
async function tabTo(name) {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab')
    const on = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent)
    if (on === name) return
  }
  assert.fail(`Tab does not reach ${name}`)
}
const saved = () => core.request('quick.list')
const runs = async () => (await calls()).filter((c) => c.method === 'quick.run').map((c) => c.params)
const pick = async (name) => {
  await page.keyboard.press('Control+Shift+K')
  await page.getByRole('dialog', { name: 'Quick switcher' }).waitFor()
  await page.keyboard.type(name)
  await page.locator('.sw .hrow.on .kind', { hasText: 'Saved' }).waitFor()
}

test('a command is saved, run, changed and deleted with the keyboard alone', async () => {
  await newChat()
  await run(`cd ${folder('Nakama')}`)
  await page.locator('#topline .path', { hasText: 'Nakama' }).waitFor()
  const here = await current()

  await page.keyboard.press('Control+,')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  await tabTo('Add')
  await page.keyboard.press('Enter')
  await page.keyboard.type('git status')
  await page.keyboard.press('Tab')
  await page.keyboard.type('git status')
  await page.keyboard.press('Tab')
  // The folder on screen is the first one offered.
  await page.keyboard.press('ArrowDown')
  await tabTo('Run at once')
  await page.keyboard.press('Space')
  await tabTo('Save')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Edit git status' }).waitFor()
  assert.deepEqual(await saved(), [{ id: 1, name: 'git status', text: 'git status', folder: folder('Nakama'), run: true }])

  await tabTo('Add')
  await page.keyboard.press('Enter')
  await page.keyboard.type('review')
  await page.keyboard.press('Tab')
  await page.keyboard.type('look at')
  await page.keyboard.press('Enter')
  await page.keyboard.type('the diff')
  await tabTo('Save')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Edit review' }).waitFor()
  assert.deepEqual((await saved())[1], { id: 2, name: 'review', text: 'look at\nthe diff', folder: null, run: false })
  await page.keyboard.press('Escape')

  // Into the chat on screen, and it runs.
  await pick('git status')
  await page.keyboard.press('Enter')
  await onScreen(page, 'git: ran')
  assert.deepEqual((await runs()).at(-1), { id: 1, chat: here })

  // Into a new chat of the folder.
  const count = (await chats()).length
  await pick('git status')
  await page.keyboard.press('Shift+Enter')
  await waitFor(async () => (await chats()).length === count + 1, 'a new chat')
  await page.waitForFunction((b) => window.__test.view().current !== b, here)
  await onScreen(page, 'git: ran')
  assert.equal((await chats()).find((c) => c.cwd === folder('Nakama') && c.id !== here && c.title === 'git status')?.folder, folder('Nakama'))

  // Lines that would each run are asked about first.
  await pick('review')
  await page.keyboard.press('Enter')
  const ask = page.getByRole('dialog', { name: 'Paste several lines' })
  await ask.waitFor()
  assert.ok((await ask.textContent()).includes('the diff'))
  await page.keyboard.press('Escape')
  await pick('review')
  await page.keyboard.press('Shift+Enter')
  await ask.waitFor()
  await page.keyboard.press('Escape')

  // Only typed: nothing runs.
  await newChat()
  await run('paste-on')
  await onScreen(page, 'paste-on')
  await pick('review')
  await page.keyboard.press('Enter')
  await onScreen(page, 'the diff')
  assert.ok(!(await screen(page)).includes('look: ran'))
  await page.keyboard.press('Control+C')

  await page.keyboard.press('Control+,')
  await tabTo('Move review up')
  await page.keyboard.press('Enter')
  await waitFor(async () => (await saved())[0].name === 'review', 'the new order')
  await tabTo('Edit review')
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.keyboard.type(' 2')
  await tabTo('Save')
  await page.keyboard.press('Enter')
  await waitFor(async () => (await saved())[0].name === 'review 2', 'the new name')
  await tabTo('Delete review 2')
  await page.keyboard.press('Enter')
  assert.equal((await saved()).length, 2, 'asks once more')
  await page.keyboard.press('Enter')
  await waitFor(async () => (await saved()).length === 1, 'one entry')
  // The keyboard stays in the dialog.
  await page.waitForFunction(() => document.activeElement?.textContent === 'Add')
  await page.keyboard.press('Escape')
})

test('an entry shows only in its folder and inside it, also in the menu of a + button', async () => {
  const listed = async () => {
    await page.keyboard.press('Control+Shift+K')
    await page.keyboard.type('git status')
    await page.locator('.sw .hrow').first().waitFor()
    // Asked of the core when the box opens.
    await page.waitForTimeout(200)
    const count = await page.locator('.sw .hrow .kind', { hasText: 'Saved' }).count()
    await page.keyboard.press('Escape')
    return count
  }
  mkdirSync(folder('Nakama/inner'), { recursive: true })
  await newChat()
  assert.equal(await listed(), 0, 'not in the main folder')
  await run(`cd ${folder('Nakama/inner')}`)
  await page.locator('#topline .path', { hasText: 'inner' }).waitFor()
  assert.equal(await listed(), 1, 'in a folder inside')

  const menu = page.getByRole('menuitem')
  await head(folder('PayFlow')).hover()
  await head(folder('PayFlow')).getByRole('button', { name: 'New chat in PayFlow' }).click({ button: 'right' })
  await menu.first().waitFor()
  assert.deepEqual(await menu.allTextContents(), ['New chat'])
  await page.keyboard.press('Escape')

  await head(folder('Nakama')).hover()
  await head(folder('Nakama')).getByRole('button', { name: 'New chat in Nakama' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'git status' }).waitFor()
  assert.deepEqual(await menu.allTextContents(), ['New chat', 'git status'])
  const count = (await chats()).length
  await page.getByRole('menuitem', { name: 'git status' }).click()
  await waitFor(async () => (await chats()).length === count + 1, 'a new chat')
  await onScreen(page, 'git: ran')
  assert.equal((await runs()).at(-1).folder, folder('Nakama'))
  await page.locator('#topline .newtab').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'git status' }).waitFor()
  await page.keyboard.press('Escape')
})

test('an Orchestrator has its workers under it, which stop with one click or when it is closed', async () => {
  const main = page.locator('#side .lead')
  await main.click()
  const lead = async () => (await chats()).findLast((c) => c.orchestrator)
  await waitFor(lead, 'the Orchestrator')
  const first = await lead()
  await waitFor(async () => (await current()) === first.id, 'its chat on screen')
  const started = (await calls()).findLast((c) => c.method === 'orchestrator.start').params
  assert.equal(started.folder, first.folder)

  const worker = async (title, patch) => {
    const { id } = await core.request('chat.create', { folder: first.folder, cols: 80, rows: 24 })
    await core.request('chat.rename', { chat: id, title })
    await core.request('test.patch', { chat: id, patch: { agent: 'claude', status: 'working', untouched: false, parent: first.key, ...patch } })
    await row(title).and(page.locator('.worker')).waitFor()
    return id
  }
  const made = await worker('Worker one', { copy: { ready: false, filesChanged: 2 } })
  await worker('Worker two', {})
  // Another chat of the folder does not come between them.
  await core.request('chat.create', { folder: first.folder, cols: 80, rows: 24 })
  const names = await page.locator('#side .group', { hasText: 'Worker one' }).locator('.row .nm').allInnerTexts()
  const at = names.indexOf('Orchestrator')
  assert.deepEqual(names.slice(at, at + 3), ['Orchestrator', 'Worker one', 'Worker two'])
  await core.request('test.patch', { chat: made, patch: { status: 'needs_you' } })
  await row('Worker one').locator('.mark.needs').waitFor()

  await row('Orchestrator').hover()
  await page.getByRole('button', { name: 'Stop all workers of Orchestrator' }).click()
  await row('Worker two').waitFor({ state: 'detached' })
  // What the other has changed can still be kept.
  await row('Worker one').locator('.open').click()
  await page.getByRole('button', { name: 'Keep changes' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Stop all workers of Orchestrator' }).count(), 0)

  await worker('Worker three', {})
  const close = () => row('Orchestrator').getByRole('button', { name: 'Close Orchestrator' }).click()
  const dialog = page.getByRole('dialog', { name: 'Close chat' })
  await row('Orchestrator').hover()
  await close()
  await dialog.getByText('What should happen to its workers?').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  assert.ok((await chats()).some((c) => c.id === first.id))
  await row('Orchestrator').hover()
  await close()
  await dialog.getByRole('button', { name: 'Stop them' }).click()
  await row('Orchestrator').waitFor({ state: 'detached' })
  await row('Worker three').waitFor({ state: 'detached' })
  assert.equal(await row('Worker one').and(page.locator('.worker')).count(), 0)

  // They may also go on without it.
  await main.click()
  await waitFor(async () => (await lead())?.id > first.id, 'another Orchestrator')
  const { key } = await lead()
  const left = await worker('Worker four', { parent: key })
  await row('Orchestrator').hover()
  await close()
  await dialog.getByRole('button', { name: 'Keep them running' }).click()
  await row('Orchestrator').waitFor({ state: 'detached' })
  await row('Worker four').waitFor()
  for (const chat of [made, left]) await core.request('chat.close', { chat, force: true })
})

test('without a core that knows it, or with it switched off, there is no Orchestrator', async () => {
  const entry = page.locator('#side .lead')
  const { tools } = await core.request('state.get')
  await core.request('tools.switch', { group: 'orchestrator', on: false })
  await entry.waitFor({ state: 'detached' })
  await core.request('tools.switch', { group: 'orchestrator', on: true })
  await entry.waitFor()
  await core.request('test.emit', { event: 'tools.updated', data: { tools: { ...tools, groups: tools.groups.slice(0, 1) } } })
  await entry.waitFor({ state: 'detached' })
  await core.request('tools.switch', { group: 'orchestrator', on: true })
})

test('the theme can be overridden', async () => {
  const background = () => page.evaluate(() => window.__test.terminal().options.theme.background)
  for (const [name, colour] of [['Light', '#fdfcfa'], ['Dark', '#0e1319']]) {
    await page.getByRole('button', { name: 'Theme' }).click()
    await page.getByRole('menuitem', { name: new RegExp(name) }).click()
    await page.waitForFunction((c) => window.__test.terminal().options.theme.background === c, colour)
    assert.equal(await background(), colour)
  }
  assert.equal(JSON.parse(readFileSync(join(sb.profile, 'prefs.json'), 'utf8')).theme, 'dark')
})

test('the window reconnects after the core restarts', async () => {
  core.close()
  const pidFile = join(sb.data, 'core.pid')
  const old = readFileSync(pidFile, 'utf8')
  process.kill(Number(old), 'SIGKILL')
  await page.getByRole('heading', { name: 'No open chats' }).waitFor({ timeout: 15000 })
  assert.notEqual(readFileSync(pidFile, 'utf8'), old)
  core = await coreClient(sb.socket)
  await page.locator('#side .group.pinned', { hasText: 'Nakama' }).waitFor()
  await newChat()
  await run('again')
  await onScreen(page, 'again: ran')
})

test('keep running leaves the shell alive, and the next window shows it again', async () => {
  const id = await current()
  await core.request('test.patch', { chat: id, patch: { agent: 'claude', status: 'working' } })
  await row('again').locator('.mark.working').waitFor()
  await page.getByRole('button', { name: 'Close window' }).click()
  const gone = app.waitForEvent('close')
  // The window may be gone before the click has finished reporting.
  await page.getByRole('button', { name: 'Keep them running' }).click().catch(() => {})
  await gone
  assert.equal((await chats()).length, 1)
  ;({ app, page, errors: errors.later } = await launch(sb, env))
  await onScreen(page, 'again: ran')
  assert.equal(await page.evaluate(() => window.__test.view().programsCopy), false, 'the switch is remembered')
})

test('stop them ends the core with the window', async () => {
  await page.getByRole('button', { name: 'Close window' }).click()
  const gone = app.waitForEvent('close')
  // The window may be gone before the click has finished reporting.
  await page.getByRole('button', { name: 'Stop them' }).click().catch(() => {})
  await gone
  const pid = Number(readFileSync(join(sb.data, 'core.pid'), 'utf8'))
  await waitFor(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 'the core to leave')
  core.close()
  core = null
})

test('a core that cannot start is explained in plain words, and the page stays shut in', async () => {
  const other = makeSandbox()
  try {
    mkdirSync(other.dir, { recursive: true })
    const run = await launch(other, { ...appEnv(other, display), CORE_BIN: join(other.dir, 'missing') })
    await run.page.getByRole('heading', { name: 'The core could not start' }).waitFor({ timeout: 10000 })
    await run.page.getByRole('alert').waitFor()
    await run.page.getByRole('button', { name: 'Try again' }).click()
    assert.deepEqual(run.errors, [])

    const seen = await run.page.evaluate(async () => ({
      node: typeof require + typeof process + typeof module,
      opened: window.open('https://example.com/'),
      policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? '',
      bridge: Object.keys(window.app).includes('ipcRenderer'),
      shutdown: (await window.app.request('core.shutdown', { force: true })).ok,
    }))
    assert.equal(seen.node, 'undefinedundefinedundefined')
    assert.equal(seen.opened, null)
    assert.match(seen.policy, /default-src 'none'/)
    assert.equal(seen.bridge, false)
    assert.equal(seen.shutdown, false)
    // Last, because the automation goes on waiting for a page that is never allowed to load.
    await run.page.evaluate(() => void setTimeout(() => (location.href = 'https://example.com/')))
    await new Promise((done) => setTimeout(done, 300))
    const open = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()))
    assert.deepEqual(open, ['app://page/index.html'])
    await run.app.close()
  } finally {
    await cleanUp(other)
  }
})

// xterm says this when one of its own tidy-up jobs ran long on a busy machine: a stutter worth
// knowing about, not an error. It is printed; everything else fails.
const SLOW_IDLE_JOB = /^warning: task queue exceeded allotted deadline by \d+ms$/

test('nothing was written to the console as an error or warning', (t) => {
  const said = [...errors, ...(errors.later ?? [])]
  for (const line of said.filter((l) => SLOW_IDLE_JOB.test(l))) t.diagnostic(line)
  assert.deepEqual(said.filter((l) => !SLOW_IDLE_JOB.test(l)), [])
})
