/** Chats with Claude Code as conversations: the built app against the real core, with a stand-in for Claude Code. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, dragFiles, launch, makeSandbox, realCore, resize, root, startDisplay, waitFor } from './harness.mjs'

const skip = process.platform === 'win32' ? 'Windows has no conversation view' : !existsSync(realCore) && 'core/target/release/core is not built'
const SHOTS = process.env.SHOTS
const SLOW = 20000

let sb, display, env, app, page, core
const errors = []

before(async () => {
  if (skip) return
  sb = makeSandbox()
  const bin = join(sb.home, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'test/e2e/fixtures/claude.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(sb.home, '.bashrc'), `PATH='${bin}':$PATH\nPS1='\\w \\$ '\nunset HISTFILE\n`)
  display = await startDisplay(sb)
  env = appEnv(sb, display, { core: realCore, shell: '/bin/bash' })
  await open()
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
})

after(async () => {
  if (skip) return
  core?.close()
  await shut().catch(() => {})
  display?.stop()
  await cleanUp(sb)
})

async function open() {
  const one = await launch(sb, env)
  ;({ app, page } = one)
  errors.push(one.errors)
  await resize(app, 1300, 860)
}

/** Closes the window; agents at work go on, which it asks about. */
async function shut() {
  const closed = app.waitForEvent('close').then(() => true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const keep = page.getByRole('dialog', { name: 'Close window' }).getByRole('button', { name: 'Keep them running' })
  if ((await Promise.race([closed, keep.waitFor().then(() => false)])) === false) await keep.click().catch(() => {}) // The window may be gone before the click is done.
  await closed
}

const chatOf = async (id) => (await core.request('state.get')).chats.find((c) => c.id === id)
const status = (id, want) => waitFor(async () => (await chatOf(id))?.status === want, `a chat that is ${want}`, SLOW)
const talk = (id) => page.locator(`.talk[data-chat="${id}"]`)
const say = (id) => talk(id).locator('.say')
const line = (id, text) => talk(id).locator('.line', { hasText: text })
const top = (name) => page.locator('#topline').getByRole('button', { name, exact: true })
/** One turn in the terminal on screen, to its end. */
async function tell(id, text) {
  core.input(id, `${text}\r`)
  await printed(`heard ${text}`)
}
/** Tries until the core takes it: it may still see what was typed or done a moment ago. */
const toConversation = (id) =>
  waitFor(async () => {
    await top('Conversation').click({ timeout: 300 }).catch(() => {})
    return talk(id).isVisible()
  }, 'the conversation', SLOW)
const toast = (text) => page.locator('#toast, .toast', { hasText: text }).first().waitFor()
const printed = (text) => page.waitForFunction((t) => window.__test.screen().includes(t), text, { timeout: SLOW })
const send = async (id, text) => {
  await say(id).fill(text)
  await say(id).press('Enter')
}
const request = (id) => talk(id).locator('.request')
const press = (id, name) => request(id).getByRole('button', { name, exact: true }).click()
const shot = async (name) => {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['dark', 'light']) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.waitForTimeout(900)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}

/** A chat in which the stand-in runs in a terminal and has had one message. */
async function claude(title, folder = join(sb.main, 'Nakama')) {
  const { id } = await core.request('chat.create', { folder, cols: 100, rows: 30 })
  await core.request('chat.rename', { chat: id, title })
  await page.locator('#side', { hasText: title }).waitFor()
  await page.locator('#side').getByText(title, { exact: true }).click()
  await page.waitForFunction(() => /\$ \s*$/.test(window.__test.screen()), null, { timeout: SLOW })
  core.input(id, 'claude\r')
  await printed('terminal is ready')
  return id
}
async function conversation(title, folder) {
  const id = await claude(title, folder)
  await tell(id, 'first words')
  await top('Conversation').click()
  await line(id, 'heard first words').waitFor({ timeout: SLOW })
  await ready(id)
  return id
}
/** Open, so that it takes messages. */
const ready = async (id) => {
  await line(id, 'Claude Code asks for permission here').waitFor({ timeout: SLOW })
  await talk(id).locator('.talkstate').waitFor({ state: 'detached' })
}

test('a conversation goes from the terminal to this view and back with nothing lost', { skip }, async () => {
  const id = await claude('There and back')
  await top('Conversation').click()
  await toast('There is no conversation yet.')
  await tell(id, 'one in the terminal')
  core.input(id, 'not sent')
  await printed('not sent')
  await waitFor(async () => {
    await top('Conversation').click()
    return page.getByText('You typed a message that is not sent.').isVisible()
  }, 'the refusal for what is typed')
  core.input(id, '\x15')
  await toConversation(id)
  await ready(id)
  await line(id, 'heard one in the terminal').waitFor()
  assert.equal(await page.locator('.term:not([hidden])').count(), 0)
  assert.equal(await page.evaluate(() => document.activeElement.className), 'say')
  await page.keyboard.type('two here')
  await page.keyboard.press('Enter')
  await line(id, 'heard two here').waitFor()
  assert.equal(await say(id).inputValue(), '')
  await waitFor(async () => (await chatOf(id)).status !== 'working', 'the end of the turn')
  await top('Terminal').click()
  for (const text of ['one in the terminal', 'heard one in the terminal', 'two here', 'heard two here']) await printed(`kept:${text}:`)
  assert.equal(await talk(id).count(), 0)
  await tell(id, 'three in the terminal')
  await toConversation(id)
  await line(id, 'heard three in the terminal').waitFor({ timeout: SLOW })
  const all = await talk(id).locator('.line.user, .line.text').allInnerTexts()
  assert.deepEqual(all.map((t) => t.trim()), ['one in the terminal', 'two here', 'three in the terminal'].flatMap((t) => [t, `heard ${t}`]))
})

test('nothing runs before a request is allowed, and no key answers it by accident', { skip }, async () => {
  const id = await conversation('Requests')
  const made = join(sb.home, 'made')
  await send(id, `run touch ${made}`)
  await say(id).pressSequentially('still typing')
  await request(id).waitFor()
  assert.equal(await request(id).locator('pre').innerText().then((t) => t.includes(`touch ${made}`)), true)
  // The field keeps the keyboard, and Enter in it sends or does nothing, but never answers.
  for (const key of ['Enter', ' ', 'y', 'a']) await page.keyboard.press(key)
  await page.waitForTimeout(900)
  assert.equal(await page.evaluate(() => document.activeElement.className), 'say')
  assert.ok(await request(id).isVisible())
  assert.ok(!existsSync(made), 'it waits')
  assert.equal((await chatOf(id)).status, 'needs_you')
  await shot('request')
  await request(id).getByLabel('Words for a refusal').fill('not now')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  assert.ok(await request(id).isVisible(), 'Enter in the words answers nothing')
  await press(id, 'Refuse')
  await line(id, 'refused: not now').waitFor()
  assert.ok(!existsSync(made))
  await talk(id).locator('.fold .word.refused').first().waitFor()
  assert.equal(await page.evaluate(() => document.activeElement.className), 'say')

  await say(id).fill('')
  await send(id, `run touch ${made}`)
  await request(id).waitFor()
  assert.ok(await request(id).getByRole('button', { name: 'Allow' }).isDisabled(), 'a click meant for something else')
  await press(id, 'Allow')
  await line(id, 'allowed it').waitFor()
  assert.ok(existsSync(made))
  await talk(id).locator('.fold .word.allowed').waitFor()
})

test('one that was answered elsewhere goes without an error', { skip }, async () => {
  const id = await conversation('Elsewhere')
  await send(id, 'run true')
  await request(id).waitFor()
  const { items } = await core.request('talk.attach', { chat: id })
  const asked = items.find((i) => i.state === 'waiting')
  // The answer of this window is held until the other one has answered.
  await waitFor(() => request(id).getByRole('button', { name: 'Refuse' }).isEnabled(), 'the buttons')
  await Promise.all([core.request('talk.answer', { chat: id, request: asked.request, allow: true }), request(id).getByRole('button', { name: 'Refuse' }).click({ timeout: 1000 }).catch(() => {})])
  await request(id).waitFor({ state: 'detached' })
  await talk(id).locator('.fold .word.allowed, .fold .word.refused').waitFor()
  assert.equal(await page.getByText(/went wrong|already|answered/i).count(), 0)
})

test('a question with options and free text', { skip }, async () => {
  const id = await conversation('Questions')
  await send(id, 'question')
  await request(id).waitFor()
  assert.ok(await request(id).getByRole('button', { name: 'Answer', exact: true }).isDisabled())
  await request(id).getByRole('radio', { name: 'Right' }).check()
  await request(id).getByRole('checkbox', { name: 'Water' }).check()
  await request(id).getByRole('checkbox', { name: 'Map' }).check()
  await shot('question')
  await press(id, 'Answer')
  await line(id, '"Which way?":"Right"').filter({ hasText: '"What to take?":["Water","Map"]' }).waitFor()
  await send(id, 'own')
  await request(id).waitFor()
  await request(id).getByLabel('Your own answer').fill('the blue one')
  await press(id, 'Answer')
  await line(id, 'answered {"Your name for it?":"the blue one"}').waitFor()
  await send(id, 'question')
  await request(id).waitFor()
  await press(id, 'Do not answer')
  await line(id, 'refused:').waitFor()
})

test('one that is too long to show says so', { skip }, async () => {
  const id = await conversation('Long')
  await send(id, 'long')
  await request(id).getByText('Not all of it is shown').waitFor()
  assert.ok(!(await request(id).innerText()).includes('THE END'))
  const box = await request(id).boundingBox()
  const pane = await talk(id).boundingBox()
  assert.ok(box.height < pane.height * 0.7, 'the conversation stays in sight')
  await press(id, 'Refuse')
  await line(id, 'refused:').waitFor()
})

test('hostile text is only text', { skip }, async () => {
  const id = await conversation('Hostile')
  const title = await page.title()
  await send(id, 'hostile')
  await request(id).waitFor()
  await line(id, '<div id="evil"').waitFor()
  const tool = talk(id).locator('.fold', { hasText: '<img src=x' })
  await tool.click()
  await talk(id).locator('pre[aria-label="Result"]', { hasText: '<script>' }).waitFor()
  const found = await talk(id).evaluate((el) => ({
    bad: el.querySelectorAll('img, script, iframe, #evil, b[id], [onclick], [onerror]').length,
    links: [...el.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? ''),
    wide: [...el.querySelectorAll('.line, .request, .lines')].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
    sideways: el.scrollWidth > el.clientWidth,
  }))
  assert.deepEqual([found.bad, found.wide, found.sideways], [0, 0, false])
  assert.ok(found.links.every((l) => !/^javascript/i.test(l)), String(found.links))
  // What turns the order of letters round is shown as a sign where it is asked about.
  assert.match(await request(id).innerText(), /‹U\+202E›on/)
  assert.match(await talk(id).locator('pre[aria-label="Input"]').innerText(), /‹U\+202E›gnp\.exe/)
  await talk(id).getByText('a script').click()
  assert.equal(await page.title(), title)
  await press(id, 'Do not answer')
  await talk(id).locator('.lines').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await line(id, 'refused:').waitFor()
  await shot('hostile')
})

test('stop, by the button and by Escape', { skip }, async () => {
  const id = await conversation('Stop')
  await send(id, 'hang')
  await status(id, 'working')
  await talk(id).getByRole('button', { name: 'Stop' }).click()
  await waitFor(async () => (await chatOf(id)).status !== 'working', 'the stop')
  await send(id, 'hang')
  await status(id, 'working')
  await talk(id).getByRole('button', { name: 'Stop' }).waitFor()
  await say(id).press('Escape')
  await waitFor(async () => (await chatOf(id)).status !== 'working', 'the stop by Escape')
  await send(id, 'after it')
  await line(id, 'heard after it').waitFor()
})

test('one that ended says why and goes on, and a message that was not taken comes back', { skip }, async () => {
  const id = await conversation('Ends')
  await send(id, 'die')
  await talk(id).getByRole('button', { name: 'Continue' }).waitFor({ timeout: SLOW })
  assert.match(await talk(id).locator('.talkstate').innerText(), /\w+ \w+/)
  await send(id, 'kept for later')
  await toast('This conversation has ended.')
  assert.equal(await say(id).inputValue(), 'kept for later')
  await shot('ended')
  await talk(id).getByRole('button', { name: 'Continue' }).click()
  await talk(id).locator('.talkstate').waitFor({ state: 'detached', timeout: SLOW })
  await say(id).press('Enter')
  await line(id, 'heard kept for later').waitFor()
  await line(id, 'heard first words').waitFor()
})

test('what is typed stays while the user is elsewhere; lines, composition and files', { skip }, async () => {
  const id = await conversation('Drafts')
  const other = await conversation('Another')
  await page.locator('#side').getByText('Drafts', { exact: true }).click()
  await say(id).waitFor()
  await page.waitForFunction(() => document.activeElement.className === 'say')
  await page.keyboard.type('half')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('a thought')
  await page.locator('#side').getByText('Another', { exact: true }).click()
  await say(other).waitFor()
  assert.equal(await say(other).inputValue(), '')
  await page.locator('#side').getByText('Drafts', { exact: true }).click()
  assert.equal(await say(id).inputValue(), 'half\na thought')
  // Enter that ends a composition belongs to the input method.
  await say(id).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })))
  assert.equal(await say(id).inputValue(), 'half\na thought')
  const file = join(sb.main, 'Nakama', "a b's.txt")
  writeFileSync(file, '')
  await (await dragFiles(page, talk(id).locator('.lines'), [file])).drop()
  await page.waitForFunction(() => document.querySelector('.say').value.includes('a b'))
  const text = await say(id).inputValue()
  assert.ok(text.startsWith('half\na thought') && text.includes('a b'), text)
  assert.equal(await line(id, 'a thought').count(), 0, 'nothing was sent')
  // A saved one that is not to run at once waits in the field.
  await say(id).fill('')
  const entry = await page.evaluate(() => window.app.request('quick.save', { name: 'Later', text: 'a saved text', run: false }))
  assert.ok(entry.ok, JSON.stringify(entry))
  await page.keyboard.press('Control+Shift+K')
  await page.keyboard.type('Later')
  await page.locator('.sw .hrow.on .kind', { hasText: 'Saved' }).waitFor()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.say').value === 'a saved text')
  await page.waitForTimeout(300)
  assert.equal(await page.getByText('The window has to put this in').count(), 0)
  assert.equal(await page.evaluate(() => document.activeElement.className), 'say')
})

test('words, text that is found, the key for the view, and a narrow pane', { skip }, async () => {
  const id = await conversation('Look')
  await send(id, 'show')
  await line(id, 'What I found').waitFor()
  await talk(id).locator('.fold .word.failed').waitFor()
  await shot('words')
  await page.keyboard.press('Control+Shift+F')
  await page.keyboard.type('first words')
  await page.keyboard.press('Enter')
  await talk(id).locator('.line.found', { hasText: 'first words' }).waitFor()
  await page.keyboard.press('Escape')
  await talk(id).locator('.line.found').waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement.className === 'say')
  await waitFor(async () => (await chatOf(id)).status !== 'working', 'the end of the turn')
  await page.keyboard.press('Control+Shift+Y')
  await printed('kept:show:')
  await page.keyboard.press('Control+Shift+Y')
  await line(id, 'What I found').waitFor({ timeout: SLOW })
  await ready(id)
  await resize(app, 620, 760)
  await send(id, 'question')
  await request(id).waitFor()
  await shot('narrow')
  const wide = await talk(id).evaluate((el) => el.scrollWidth > el.clientWidth)
  assert.equal(wide, false)
  await resize(app, 1300, 860)
  await press(id, 'Do not answer')
})

test('a conversation beside a terminal, from the menu of the chat, in the size of the text', { skip }, async () => {
  const id = await conversation('Left one')
  const right = await claude('Right one')
  await tell(right, 'right words')
  await page.locator(`#topline .tab[data-chat="${id}"]`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show at the right' }).click()
  await talk(id).waitFor()
  await waitFor(() => page.evaluate(() => document.activeElement.className === 'say'), 'the keyboard in the conversation')
  await page.keyboard.type('to the left')
  assert.equal(await say(id).inputValue(), 'to the left')
  // Panes change with the keys that they change with in a terminal.
  const left = (await talk(id).boundingBox()).x < (await page.locator('.term:not([hidden])').boundingBox()).x
  await page.keyboard.press(`Control+Shift+Arrow${left ? 'Right' : 'Left'}`)
  await page.waitForFunction(() => document.activeElement.classList.contains('xterm-helper-textarea'))
  await page.keyboard.type('into the terminal')
  await printed('into the terminal')
  assert.equal(await say(id).inputValue(), 'to the left')
  await page.keyboard.press('Control+U')
  await talk(id).locator('.lines').click()
  await waitFor(() => page.evaluate(() => document.activeElement.className === 'say'), 'the keyboard after a click')
  await shot('panes')
  const size = () => say(id).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  const was = await size()
  await page.keyboard.press('Control+=')
  await waitFor(async () => (await size()) > was, 'larger text')
  await page.keyboard.press('Control+0')
  await page.locator('#side').getByText('Left one', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Change to Terminal' }).click()
  await talk(id).waitFor({ state: 'detached' })
  await waitFor(async () => (await page.locator('.term:not([hidden])').count()) === 2, 'two terminals')
})

test('a chat that works, asks or has no Claude Code stays in the terminal', { skip }, async () => {
  const id = await claude('Refused')
  core.input(id, 'busy\r')
  await status(id, 'working')
  await top('Conversation').click()
  await toast('Something is still running in this chat.')
  await tell(id, 'done')
  core.input(id, 'asks\r')
  await status(id, 'needs_you')
  await top('Conversation').click()
  await toast('Claude Code is asking you something.')
  assert.equal(await talk(id).count(), 0)
  await core.request('chat.create', { folder: sb.main, cols: 100, rows: 30 }).then(({ id }) => core.request('chat.rename', { chat: id, title: 'Plain' }))
  await page.locator('#side').getByText('Plain', { exact: true }).click()
  await page.locator('#topline', { hasText: 'projects' }).waitFor()
  assert.equal(await top('Conversation').count(), 0)
  await page.keyboard.press('Control+Shift+Y')
  await toast('Only a chat in which Claude Code runs')
})

test('a separate copy and the marks stay, and a notification comes', { skip }, async () => {
  const folder = join(sb.main, 'PayFlow')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.invalid', ...args], { cwd: folder, env, stdio: 'ignore' })
  git('init', '-b', 'main')
  writeFileSync(join(folder, 'a.txt'), 'a\n')
  git('add', '.')
  git('commit', '-m', 'a')
  const first = await claude('Holds the folder', folder)
  core.input(first, 'busy\r')
  await status(first, 'working')
  const id = await conversation('In a copy', folder)
  const copy = (await chatOf(id)).copy?.folder
  assert.ok(copy, 'it works in a separate copy')
  await send(id, 'run pwd > where.txt')
  await request(id).waitFor()
  await page.locator('#side .mark.needs').first().waitFor()
  await press(id, 'Allow')
  await line(id, 'allowed it').waitFor()
  assert.ok(!existsSync(join(folder, 'where.txt')), 'the folder itself is not touched')
  assert.equal((await chatOf(id)).copy.folder, copy)
  // Elsewhere, so that the end of the turn is news.
  const notes = () => app.evaluate(() => globalThis.recorded.notifications)
  await page.locator('#side').getByText('Holds the folder', { exact: true }).click()
  const before = (await notes()).length
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('blur'))
  await core.request('talk.send', { chat: id, text: 'run true' })
  await status(id, 'needs_you')
  await waitFor(async () => (await notes()).length > before, 'a notification')
  assert.match((await notes()).at(-1).title + (await notes()).at(-1).body, /In a copy/)
  core.input(first, 'done\r')
})

test('an element picked in a web page goes into the message field, also while something is asked', { skip }, async () => {
  const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><body style="margin:0"><button id="buy" style="display:block;width:100%;height:100vh">Buy</button>'))
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const site = `http://127.0.0.1:${server.address().port}/`
  const id = await conversation('Picks')
  await send(id, 'run true')
  await request(id).waitFor()
  await say(id).fill('Look at this: ')
  await page.keyboard.press('Control+Shift+G')
  await page.getByRole('textbox', { name: 'Address' }).fill(site)
  await page.keyboard.press('Enter')
  const inPage = (run) => app.evaluate(({ webContents }, [url, run]) => webContents.getAllWebContents().find((c) => c.getURL() === url)?.executeJavaScript(run, true), [site, run])
  await waitFor(() => inPage(`!!document.getElementById('buy') && document.readyState === 'complete'`).catch(() => false), 'the page')

  const picking = (state) => page.locator('.picking').waitFor({ state })
  // Escape ends the picking and leaves the agent alone.
  await page.keyboard.press('Control+Shift+I')
  await picking('visible')
  await say(id).focus()
  await page.keyboard.press('Escape')
  await picking('detached')
  assert.ok(await request(id).isVisible())

  await page.keyboard.press('Control+Shift+I')
  await picking('visible')
  await app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)
    contents.sendInputEvent({ type: 'mouseMove', x: 60, y: 60 })
    for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: 60, y: 60, button: 'left', clickCount: 1 })
  }, site)
  // The chat of an earlier test lies beside it, so the user is asked.
  await page.getByRole('menuitem', { name: 'Put it into Picks' }).click()
  await waitFor(async () => (await say(id).inputValue()).includes('selector: #buy'), 'the element in the field')
  assert.match(await say(id).inputValue(), /^Look at this: An element of a web page, picked in Skanda/)
  assert.ok(await request(id).isVisible(), 'nothing is answered')
  assert.equal(await line(id, 'picked in Skanda').count(), 0, 'nothing is sent')
  await say(id).fill('')
  await press(id, 'Allow')
  await line(id, 'allowed it').waitFor()
  await page.locator('.pane.web').getByRole('button', { name: /^Close/ }).click()
  await page.locator('.pane.web').waitFor({ state: 'detached' })
  server.closeAllConnections()
  server.close()
})

test('2,000 messages scroll smoothly while text streams in', { skip }, async (t) => {
  const id = await claude('Long one')
  await tell(id, 'lots')
  await top('Conversation').click()
  await line(id, 'answer 999').waitFor({ timeout: SLOW })
  await ready(id)
  await send(id, 'stream')
  await line(id, 'word40').waitFor()
  const list = talk(id).locator('.lines')
  const gap = () => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  assert.ok((await gap()) < 3, 'it stays at the end')

  // Up through all of it, a step in each picture.
  const way = await list.evaluate(async (el) => {
    const frame = () => new Promise(requestAnimationFrame)
    const times = []
    let [most, still, lowest, jump] = [0, 0, el.scrollTop, 0]
    let last = await frame()
    while (still < 60) {
      const line = [...el.querySelectorAll('.line')].find((l) => l.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 100)
      const was = line.getBoundingClientRect().top
      const from = el.scrollTop
      el.scrollTop -= 700
      const moved = from - el.scrollTop
      const now = await frame()
      await frame()
      times.push(now - last)
      last = await frame()
      if (line.isConnected && moved) jump = Math.max(jump, Math.abs(line.getBoundingClientRect().top - was - moved))
      most = Math.max(most, el.querySelectorAll('.line').length)
      still = moved ? 0 : still + 1
      lowest = Math.min(lowest, el.scrollTop)
    }
    return { times, most, jump, lowest }
  })
  await line(id, 'question 0').first().waitFor()
  const sorted = way.times.toSorted((a, b) => a - b)
  t.diagnostic(`${way.times.length} steps; a picture took ${sorted[sorted.length >> 1].toFixed(1)} ms, 95% under ${sorted[Math.floor(sorted.length * 0.95)].toFixed(1)} ms, the longest ${sorted.at(-1).toFixed(1)} ms; at most ${way.most} lines drawn; a line moved by ${way.jump.toFixed(1)} px`)
  assert.ok(way.most < 120, `${way.most} lines drawn`)
  assert.ok(way.jump < 3, `a line moved by ${way.jump}`)
  // Generous, for a busy computer: a list that is drawn whole takes far longer.
  assert.ok(sorted[sorted.length >> 1] < 50, `half of the pictures took ${sorted[sorted.length >> 1]} ms`)

  // The wheel gets as far as it was turned, with lines that get their real height on the way.
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await page.waitForTimeout(300)
  const at = await list.boundingBox()
  await page.mouse.move(at.x + 300, at.y + 300)
  await list.evaluate((el) => {
    window.__way = 0
    let marks = new Map()
    const step = () => {
      const now = new Map([...el.querySelectorAll('.line')].map((l) => [l.dataset.n, l.getBoundingClientRect().top]))
      const same = [...now.keys()].find((n) => marks.has(n))
      if (same) window.__way += now.get(same) - marks.get(same)
      marks = now
      requestAnimationFrame(step)
    }
    step()
  })
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, -240)
    await page.waitForTimeout(40)
  }
  await page.waitForTimeout(500)
  const wheeled = await page.evaluate(() => window.__way)
  t.diagnostic(`20 turns of the wheel by 240 px moved the lines by ${wheeled.toFixed(0)} px`)
  assert.ok(wheeled > 4300 && wheeled < 4900, `the wheel moved by ${wheeled}`)

  // Reading above, nothing moves while text streams in below.
  await list.evaluate((el) => (el.scrollTop = 4000))
  await page.waitForTimeout(300)
  const place = () => list.evaluate((el) => [...el.querySelectorAll('.line')].map((l) => [l.dataset.n, Math.round(l.getBoundingClientRect().top)]).find(([, y]) => y > 200).join())
  const was = await place()
  await page.waitForTimeout(600)
  assert.equal(await place(), was)
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await waitFor(async () => (await gap()) < 3, 'the end')
  await page.waitForTimeout(400)
  assert.ok((await gap()) < 3, 'it follows again')
  await say(id).press('Escape')
})

test('closing the window leaves the agent at work, and nothing that was said is in a log', { skip }, async () => {
  const id = await conversation('Goes on')
  await send(id, 'run touch /nonexistent/hush-command; true')
  await request(id).waitFor()
  await shut()
  assert.equal((await chatOf(id)).status, 'needs_you')
  const { items } = await core.request('talk.attach', { chat: id })
  await core.request('talk.answer', { chat: id, request: items.find((i) => i.state === 'waiting').request, allow: true })
  await waitFor(async () => !['working', 'needs_you'].includes((await chatOf(id)).status), 'work with no window')
  await core.request('talk.send', { chat: id, text: 'hush-said with no window' })
  await open()
  await page.locator('#side').getByText('Goes on', { exact: true }).click()
  await line(id, 'heard hush-said with no window').waitFor({ timeout: SLOW })
  await line(id, 'allowed it').waitFor()

  const holding = []
  const look = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) look(path)
      else if (e.isFile() && readFileSync(path).includes('hush-')) holding.push(path)
    }
  }
  for (const dir of [sb.data, sb.profile]) look(dir)
  assert.deepEqual(holding, [])
  // What xterm says when the computer is busy is no fault.
  assert.deepEqual(errors.flat().filter((e) => !e.includes('task queue exceeded allotted deadline')), [])
})
