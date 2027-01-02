/** Several panes: the built app against the fake core, and once against the real one. Steps run in order on one window. */
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, dragFiles, launch, makeSandbox, onScreen, realCore, resize, startDisplay, waitFor } from './harness.mjs'

let sb, display, env, app, page, errors, core

before(async () => {
  sb = makeSandbox()
  display = await startDisplay(sb)
  env = appEnv(sb, display)
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
})

after(async () => {
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

const view = (pick) => page.evaluate(`window.__test.view().${pick}`)
const current = () => view('current')
const at = (id) => page.waitForFunction((i) => window.__test.view().current === i, id)
const shown = () => page.evaluate(() => window.__test.report().onScreen)
const chats = () => core.request('test.chats')
const text = (chat) => page.evaluate((c) => window.__test.screen(c), chat)
const has = (chat, words) => page.waitForFunction(([c, w]) => window.__test.screen(c).includes(w), [chat, words])
const pane = (id) => page.locator(`.pane[data-chat="${id}"]`)
const tab = (id) => page.locator(`#topline .tab[data-chat="${id}"]`)
const print = (chat, words) => core.request('test.print', { chat, text: words })
const typedInto = async (chat) => (await core.request('test.calls')).filter((c) => c.method === 'input' && c.chat === chat).map((c) => c.data).join('')
const run = async (command) => {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}
/** Presses a key that opens a chat, and says which one it is. */
const opens = async (key) => {
  const old = await current()
  await page.keyboard.press(key)
  await page.waitForFunction((o) => ![o, null].includes(window.__test.view().current), old)
  await onScreen(page, '$')
  return current()
}
const sizesAgree = () =>
  waitFor(async () => {
    const all = await chats()
    const mine = await Promise.all((await shown()).map(async (id) => [all.find((c) => c.id === id).size.join(), await page.evaluate((i) => window.__test.size(i), id)]))
    return mine.every(([core, { cols, rows }]) => core === `${cols},${rows}`)
  }, 'the shells to have the size of their panes')
/** Drags a tab, or the name of a pane, to a place in a pane: parts of its width and height. */
const dragTo = async (from, id, x, y) => {
  const [a, b] = [await from.boundingBox(), (await pane(id).count()) ? await pane(id).boundingBox() : await page.locator('#terms').boundingBox()]
  await page.mouse.move(a.x + 40, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + 50, a.y + a.height / 2 + 20, { steps: 3 })
  await page.mouse.move(b.x + b.width * x, b.y + b.height * y, { steps: 4 })
  await page.locator('.dropat').waitFor()
  await page.mouse.up()
}

let first, second, third

test('with one pane there is nothing of panes to see', async () => {
  first = await opens('Enter')
  await run('one')
  await onScreen(page, 'one: ran')
  assert.equal(await page.locator('.pane, .edge').count(), 0)
  // Without panes the arrows reach the shell.
  await page.keyboard.press('Control+Shift+ArrowLeft')
  await waitFor(async () => (await typedInto(first)).includes('\x1b[1;6D'), 'the arrow')
})

test('a key splits the pane: a new chat beside it, with the right size from the start', async () => {
  const wide = (await page.evaluate(() => window.__test.size())).cols
  second = await opens('Control+Shift+E')
  assert.deepEqual(await shown(), [first, second])
  const made = (await core.request('test.calls')).filter((c) => c.method === 'chat.create').at(-1).params
  assert.deepEqual({ cols: made.cols, rows: made.rows }, await page.evaluate(() => window.__test.size()), 'the new shell started with the size of its pane')
  assert.ok(made.cols < wide / 2)
  await sizesAgree()
  assert.equal((await page.evaluate(() => window.__test.report())).webgl, true)
})

test('both panes show what is printed, and only the marked one is typed into', async () => {
  await Promise.all([print(first, 'left-side\r\n'), print(second, 'right-side\r\n')])
  await has(first, 'left-side')
  await has(second, 'right-side')
  assert.deepEqual(await page.locator('.pane.at').evaluateAll((all) => all.map((p) => Number(p.dataset.chat))), [second])

  const before = await typedInto(first)
  await run('two')
  await has(second, 'two: ran')
  assert.equal(await typedInto(first), before)

  // A click brings the keyboard over, and the tabs and the sidebar follow.
  await pane(first).locator('header').click()
  await at(first)
  await run('uno')
  await has(first, 'uno: ran')
  assert.ok(!(await text(second)).includes('uno'))
  await page.locator('#topline .tab.sel[data-chat="' + first + '"]').waitFor()
  const box = await pane(second).boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await at(second)
  await page.locator(`.pane.at[data-chat="${second}"]`).waitFor()
  await run('dos')
  await has(second, 'dos: ran')
})

test('a chat is never shown twice: choosing it goes to its pane', async () => {
  await tab(first).locator('.open').click()
  await at(first)
  assert.deepEqual(await shown(), [first, second])
  await page.keyboard.press('Control+Tab')
  await at(second)
  assert.deepEqual(await shown(), [first, second])
  await page.keyboard.press('Control+Shift+ArrowLeft')
  await at(first)
  await page.keyboard.press('Control+Shift+ArrowLeft')
  assert.equal(await current(), first, 'nothing further left')
  await page.keyboard.press('Control+Shift+ArrowRight')
  await at(second)
})

test('closing a pane keeps its chat, and a chat can be put back by its tab', async () => {
  await page.keyboard.press('Control+Shift+P')
  await at(first)
  assert.deepEqual(await shown(), [first])
  assert.equal(await page.locator('.pane').count(), 0)
  assert.equal((await chats()).length, 2)
  await sizesAgree()

  await dragTo(tab(second), first, 0.95, 0.5)
  await at(second)
  assert.deepEqual(await shown(), [first, second])
  // By the name of its pane, to the other side.
  await dragTo(pane(second).locator('header'), first, 0.05, 0.6)
  await page.waitForFunction((ids) => window.__test.report().onScreen.join() === ids, `${second},${first}`)
  // To the middle: the two trade places.
  await dragTo(pane(first).locator('header'), second, 0.5, 0.5)
  await page.waitForFunction((ids) => window.__test.report().onScreen.join() === ids, `${first},${second}`)
  await at(first)
  await sizesAgree()

  await pane(second).getByRole('button', { name: /^Close the pane/ }).click()
  await pane(second).waitFor({ state: 'detached' })
  await tab(second).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show below' }).click()
  await at(second)
  const [above, below] = [await pane(first).boundingBox(), await pane(second).boundingBox()]
  assert.ok(below.y > above.y && below.x === above.x)
})

test('the edge moves with the mouse and with keys, and both shells are told', async () => {
  const rows = (id) => page.evaluate((i) => window.__test.size(i).rows, id)
  const before = await rows(first)
  const edge = await page.locator('.edge').boundingBox()
  await page.mouse.move(edge.x + 200, edge.y + 4)
  await page.mouse.down()
  await page.mouse.move(edge.x + 200, edge.y + 160, { steps: 6 })
  await page.mouse.up()
  await page.waitForFunction(([i, r]) => window.__test.size(i).rows > r + 3, [first, before])
  await sizesAgree()
  const then = await rows(first)
  // The keyboard went back to the terminal.
  await page.keyboard.press('Alt+Shift+ArrowUp')
  await page.waitForFunction(([i, r]) => window.__test.size(i).rows < r, [first, then])
  await sizesAgree()
})

test('four panes are the most, and a tab then takes the place of one', async () => {
  third = await opens('Control+Shift+E')
  await page.keyboard.press('Control+Shift+ArrowUp')
  await at(first)
  const fourth = await opens('Control+Shift+E')
  assert.equal((await shown()).length, 4)
  const count = (await chats()).length
  await page.keyboard.press('Control+Shift+E')
  await page.locator('.toast', { hasText: 'There is room for 4 panes.' }).waitFor()
  assert.equal((await chats()).length, count, 'no chat was opened')
  // All four print at once.
  for (const id of await shown()) await print(id, `all-${id}\r\n`)
  for (const id of await shown()) await has(id, `all-${id}`)

  const fifth = await opens('Control+Shift+D')
  const now = await shown()
  assert.ok(now.includes(fifth) && !now.includes(fourth) && now.length === 4)
  await core.request('chat.close', { chat: fifth })
  await waitFor(async () => (await shown()).length === 3, 'its pane to close')
  await core.request('chat.close', { chat: fourth })
  await tab(fourth).waitFor({ state: 'detached' })
  assert.deepEqual(new Set(await shown()), new Set([first, second, third]))
  await sizesAgree()
})

test('find, copies by programs and dropped files belong to the right pane', async () => {
  await page.keyboard.press('Control+Shift+F')
  const [find, over] = [await page.locator('.find').boundingBox(), await pane(await current()).boundingBox()]
  assert.ok(find.y > over.y && find.x + find.width < over.x + over.width, 'over the pane it looks in')
  await page.keyboard.press('Escape')

  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())
  await app.evaluate(({ clipboard }) => clipboard.writeText('mine'))
  const [mine, other] = [await current(), (await shown()).find((c) => c !== first)]
  assert.equal(mine, first)
  await print(other, '\x1b]52;c;aGk=\x07seen-other\r\n')
  await has(other, 'seen-other')
  assert.equal(await clipboard(), 'mine', 'a pane without the keyboard may not copy')
  await print(mine, '\x1b]52;c;aGk=\x07')
  await waitFor(async () => (await clipboard()) === 'hi', 'the copy')

  const file = join(sb.main, 'dropped.txt')
  writeFileSync(file, '')
  const before = await typedInto(mine)
  await (await dragFiles(page, pane(other), [file])).drop()
  await at(other)
  await waitFor(async () => (await typedInto(other)).endsWith(`'${file}' `), 'the path in the pane it was dropped on')
  assert.equal(await typedInto(mine), before)
  await page.keyboard.press('Control+C')
})

test('each folder has its own panes, and a finished agent keeps its mark until its pane has the keyboard', async () => {
  const mine = await shown()
  const added = await core.request('chat.create', { folder: join(sb.main, 'Nakama'), cols: 80, rows: 24 })
  await page.locator(`#side .fhead[data-folder="${join(sb.main, 'Nakama')}"]`).waitFor()
  await page.locator('#side .group', { has: page.locator(`.fhead[data-folder="${join(sb.main, 'Nakama')}"]`) }).locator('.row .open').click()
  await at(added.id)
  assert.deepEqual(await shown(), [added.id])
  await tab(added.id).waitFor()
  await page.keyboard.press('Control+Shift+K')
  await page.keyboard.press('Enter')
  await page.waitForFunction((ids) => window.__test.report().onScreen.join() === ids, mine.join())

  const other = mine.find((c) => c !== first)
  await tab(first).locator('.open').click()
  await core.request('test.patch', { chat: other, patch: { agent: 'claude', status: 'finished' } })
  await pane(other).locator('.mark.ready').waitFor()
  assert.equal((await chats()).find((c) => c.id === other).status, 'finished')
  await pane(other).locator('header').click()
  await waitFor(async () => (await chats()).find((c) => c.id === other).status === 'idle', 'the chat to count as seen')
  await core.request('chat.close', { chat: added.id })
})

test('closing a chat closes its pane, and the next window has the panes as they were', async () => {
  await tab(third).locator('.open').click()
  await at(third)
  await page.keyboard.press('Control+Shift+W')
  await waitFor(async () => (await shown()).length === 2, 'its pane to close')
  assert.ok([first, second].includes(await current()), 'the keyboard went to a pane that is left')
  const [boxes, mine, focus] = [await page.evaluate(() => [...document.querySelectorAll('.pane')].map((p) => p.getAttribute('style'))), await shown(), await current()]
  await app.close()
  // One that was used last, but is in no pane, must not take one of them.
  const last = await core.request('chat.create', { folder: sb.main, cols: 80, rows: 24 })
  core.input(last.id, 'later\r')
  const again = await launch(sb, env)
  ;({ app, page } = again)
  errors.push(...again.errors)
  await resize(app, 1440, 900)
  await page.waitForFunction((ids) => window.__test.report().onScreen.join() === ids, mine.join())
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.pane')].map((p) => p.getAttribute('style'))), boxes)
  assert.ok(mine.includes(focus))
  await has(first, 'uno: ran')
  await has(second, 'dos: ran')
  await sizesAgree()
})

test('nothing was written to the console as an error or warning', () => {
  assert.deepEqual(errors.filter((l) => !/^warning: task queue exceeded allotted deadline/.test(l)), [])
})

test('after "Stop them" the real core opens the chats again, in their panes', { skip: !existsSync(realCore) && 'core/target/release/core is not built' }, async () => {
  const other = makeSandbox()
  const shell = ['/usr/bin/zsh', '/bin/zsh', '/bin/bash'].find((s) => existsSync(s))
  const real = appEnv(other, display, { core: realCore, shell })
  let own
  const start = async () => {
    own = await launch(other, real)
    return own.page
  }
  const ready = (p) => p.waitForFunction(() => /[%$#]\s*$/m.test(window.__test.screen()))
  const type = async (p, words) => {
    await ready(p)
    await p.keyboard.type(`echo ${words}\n`)
    await p.waitForFunction((w) => window.__test.screen().includes(`\n${w}`), words)
  }
  try {
    let p = await start()
    const client = await coreClient(other.socket)
    await client.request('settings.setMainFolder', { path: other.main })
    client.close()
    await p.reload()
    await p.getByRole('heading', { name: 'No open chats' }).waitFor()
    await p.keyboard.press('Enter')
    await type(p, 'a-side')
    const old = await p.evaluate(() => window.__test.view().current)
    await p.keyboard.press('Control+Shift+E')
    await p.waitForFunction((o) => window.__test.view().current !== o, old)
    await type(p, 'b-side')
    // One pane prints without end: typing in the other does not wait for it, and it can still be stopped.
    await p.keyboard.press('Control+Shift+ArrowLeft')
    await p.keyboard.type('yes\n')
    await p.waitForFunction(() => /(\ny){20}/.test(window.__test.screen()))
    await p.keyboard.press('Control+Shift+ArrowRight')
    await p.waitForFunction((o) => window.__test.view().current !== o, old)
    await p.waitForTimeout(1500)
    const from = Date.now()
    await type(p, 'no-wait')
    assert.ok(Date.now() - from < 1000, `typing took ${Date.now() - from} ms beside a busy pane`)
    await p.keyboard.press('Control+Shift+ArrowLeft')
    await p.keyboard.press('Control+C')
    await type(p, 'stopped')
    const panes = await p.evaluate(() => JSON.stringify(window.__test.view().layouts))
    // The question that closing the window asks while agents work.
    await own.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app-event', { event: 'app.confirmClose', data: {} }))
    const gone = own.app.waitForEvent('close')
    await p.getByRole('button', { name: 'Stop them' }).click().catch(() => {})
    await gone
    await waitFor(() => !existsSync(other.socket), 'the core to leave')
    p = await start()
    await p.waitForFunction(() => window.__test.report().onScreen.length === 2)
    assert.equal(await p.evaluate(() => JSON.stringify(window.__test.view().layouts)), panes)
  } finally {
    await own?.app.close().catch(() => {})
    await cleanUp(other)
  }
})
