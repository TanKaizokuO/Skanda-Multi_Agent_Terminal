/** The same basics against the real core and real shells. Skipped when the core is not built. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, dragFiles, launch, makeSandbox, onScreen, realCore, resize, screen, startDisplay, waitFor } from './harness.mjs'

const skip = !existsSync(realCore) && 'core/target/release/core is not built'
const shell = ['/usr/bin/zsh', '/bin/zsh', '/bin/bash'].find((s) => existsSync(s))
let sb, display, env, app, page, errors

before(async () => {
  if (skip) return
  sb = makeSandbox()
  writeFileSync(join(sb.main, 'Nakama/notes.txt'), Array.from({ length: 500 }, (_, i) => `note line ${i + 1}`).join('\n') + '\n')
  display = await startDisplay(sb)
  env = appEnv(sb, display, { core: realCore, shell })
  env.PATH = `${join(sb.home, 'bin')}:${env.PATH ?? process.env.PATH}`
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
})

after(async () => {
  if (skip) return
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

afterEach(async (t) => {
  if (!skip && process.env.WINDOW_TEST_KEEP && !t.passed && page) console.log(JSON.stringify(await screen(page).catch(String)))
})

const run = async (command) => {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}
const gone = (text) => page.waitForFunction((t) => !window.__test.screen().includes(t), text)
const size = () => page.evaluate(() => window.__test.size())
let mark = 0
/** What the shell itself believes the terminal's size to be. */
async function shellSize() {
  const tag = `size-${++mark}`
  await run(`echo ${tag}:$(stty size | tr ' ' x):`)
  await page.waitForFunction((t) => new RegExp(`^${t}:\\d+x\\d+:`, 'm').test(window.__test.screen()), tag)
  const [, rows, cols] = (await screen(page)).match(new RegExp(`^${tag}:(\\d+)x(\\d+):`, 'm'))
  return { cols: Number(cols), rows: Number(rows) }
}
/** The core's shells: its children. */
function shellsOfCore() {
  const pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n))
  const info = (pid) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return { pid: Number(pid), parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), args: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') }
    } catch {
      return null
    }
  }
  const all = pids.map(info).filter(Boolean)
  const core = all.find((p) => p.args[0] === realCore && p.args.includes(sb.socket))
  return { core, shells: core ? all.filter((p) => p.parent === core.pid) : [] }
}

test('first launch and a first real shell', { skip }, async () => {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, sb.main)
  await page.getByRole('button', { name: 'Choose folder…' }).click()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => /[%$#]\s*$/m.test(window.__test.screen()))
  assert.equal(shellsOfCore().shells.length, 1)
})

test('cd moves the chat to the folder', { skip }, async () => {
  await run('cd Nakama')
  await page.locator('#side .fhead .fname', { hasText: 'Nakama' }).waitFor()
  await page.locator('#topline .path', { hasText: '~/Code/projects/Nakama' }).waitFor()
})

test('Ctrl with an arrow, Delete or Backspace goes by the word', { skip }, async () => {
  await page.keyboard.type('echo one two three')
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'Delete']) await page.keyboard.press(`Control+${key}`)
  await run('X')
  await onScreen(page, '\none X three\n')
  await page.keyboard.type('echo four five six')
  await page.keyboard.press('Control+Backspace')
  await run('Y')
  await onScreen(page, '\nfour five Y\n')
})

test('colour, wide characters and emoji arrive intact', { skip }, async () => {
  await run("printf '\\e[38;2;255;100;0mtrue\\e[0m 中文 🚀 end\\n'")
  await onScreen(page, 'true 中文 🚀 end')
  const colour = await page.evaluate(() => {
    const buffer = window.__test.terminal().buffer.active
    for (let y = 0; y < buffer.length; y++) {
      const line = buffer.getLine(y)
      if (line.translateToString(true).startsWith('true 中')) return { rgb: !!line.getCell(0).isFgRGB(), wide: line.getCell(5).getWidth() }
    }
  })
  assert.deepEqual(colour, { rgb: true, wide: 2 })
})

test('a dropped file is one argument of the shell, and nothing runs until Enter', { skip }, async () => {
  const files = ["a b's.txt", 'x $HOME `y`\\z.txt'].map((name) => join(sb.main, 'Nakama', name))
  for (const file of files) writeFileSync(file, '')
  // Long paths wrap, so the lines are read as one.
  const joined = () => page.evaluate(() => window.__test.screen().replaceAll('\n', ''))
  await run('clear')
  await page.keyboard.type("printf '<%s>' ")
  await (await dragFiles(page, page.locator('.term:not([hidden])'), files)).drop()
  await page.waitForFunction(() => window.__test.screen().replaceAll('\n', '').includes('z.txt'))
  assert.ok(!(await joined()).includes('<'.concat(sb.main)), 'nothing ran yet')
  await page.keyboard.press('Enter')
  const args = files.map((file) => `<${file}>`).join('')
  await page.waitForFunction((a) => window.__test.screen().replaceAll('\n', '').includes(a), args)
})

test('the window and the shell agree on the size, before and after resizing', { skip }, async () => {
  assert.deepEqual(await shellSize(), await size())
  const before = await size()
  await resize(app, 1000, 640)
  await page.waitForFunction((c) => window.__test.size().cols < c, before.cols)
  await page.waitForTimeout(250)
  assert.deepEqual(await shellSize(), await size())
  await resize(app, 1440, 900)
  await page.waitForFunction((c) => window.__test.size().cols === c, before.cols)
  await page.waitForTimeout(250)
  assert.deepEqual(await shellSize(), await size())
})

test('a full-screen program: less, resized while open', { skip }, async () => {
  await run('less notes.txt')
  await onScreen(page, 'note line 1\n')
  assert.equal(await page.evaluate(() => window.__test.terminal().buffer.active.type), 'alternate')
  await page.keyboard.press('G')
  await onScreen(page, 'note line 500')
  const tall = (await size()).rows
  await resize(app, 1100, 700)
  await page.waitForFunction((r) => window.__test.size().rows < r, tall)
  await page.waitForTimeout(300)
  // less keeps its top line when the screen shrinks; every row must still be a note, in order.
  const notes = async () => (await screen(page)).split('\n').slice(0, -1)
  const inOrder = (lines) => assert.deepEqual(lines, lines.map((_, i) => `note line ${Number(lines[0].slice(10)) + i}`), 'no garbage after the resize')
  inOrder(await notes())
  await page.keyboard.press('g')
  await onScreen(page, 'note line 1\n')
  await page.keyboard.press('G')
  await onScreen(page, 'note line 500')
  const last = await notes()
  inOrder(last)
  assert.equal(last.at(-1), 'note line 500')
  await page.keyboard.press('q')
  await gone('note line 499')
  await resize(app, 1440, 900)
})

test('a full-screen program: vim', { skip: skip || (!existsSync('/usr/bin/vim') && !existsSync('/usr/bin/vim.tiny') && 'vim is not installed') }, async () => {
  await run('vim -u NONE -i NONE edit.txt')
  await onScreen(page, '~')
  await page.keyboard.type('ityped into vim')
  await onScreen(page, 'typed into vim')
  await page.keyboard.press('Escape')
  await run(':wq')
  await run('cat edit.txt')
  await onScreen(page, 'typed into vim\n')
  assert.equal(readFileSync(join(sb.main, 'Nakama/edit.txt'), 'utf8'), 'typed into vim\n')
})

const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())
const ownClipboard = () => app.evaluate(({ clipboard }) => clipboard.writeText('mine'))

test('a program in the shell copies with OSC 52', { skip }, async () => {
  await ownClipboard()
  await run("printf '\\e]52;c;aGk=\\a'")
  await waitFor(async () => (await clipboard()) === 'hi', 'the copy')
})

test('old output does not copy again when its chat is first shown', { skip }, async () => {
  const here = await page.evaluate(() => window.__test.view().current)
  await ownClipboard()
  // A chat made and used by another window, so this one has never shown it.
  const core = await coreClient(sb.socket)
  const chat = await core.request('chat.create', { folder: join(sb.main, 'Nakama'), cols: 80, rows: 24 })
  core.input(chat.id, "printf '\\e]52;c;b2xk\\a'; echo printed-$((1+1)); touch printed\n")
  await waitFor(() => existsSync(join(sb.main, 'Nakama/printed')), 'the old output')
  core.close()
  await page.locator(`#topline .tab[data-chat="${chat.id}"] .open`).click()
  await onScreen(page, 'printed-2\n')
  assert.equal(await clipboard(), 'mine')
  await run('exit')
  await page.waitForFunction((id) => window.__test.view().current === id, here)
})

test('closing and reopening the window leaves the shell alive', { skip }, async () => {
  await run('clear; KEPT=still-$((40+2))')
  await run('echo before-close')
  await onScreen(page, 'before-close\n')
  const before = shellsOfCore()
  await app.close()
  assert.deepEqual(shellsOfCore().shells.map((s) => s.pid), before.shells.map((s) => s.pid))
  const again = await launch(sb, env)
  ;({ app, page } = again)
  errors.push(...again.errors)
  await onScreen(page, 'before-close')
  await run('echo $KEPT')
  await onScreen(page, 'still-42')
  assert.equal(shellsOfCore().core.pid, before.core.pid, 'the same core')
})

test('an agent may list the chats once the user allows it, and not while no window is open', { skip }, async () => {
  // What an agent does in a chat; `read` keeps it there until Enter.
  const call = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_chats"}}'
  writeFileSync(join(sb.home, 'ask.sh'), `{ echo '${call}'; read -r _; } | "$SKANDA_CORE" --tools\n`)
  const question = page.getByRole('alertdialog', { name: 'An agent asks' })
  const use = () => run('clear; sh ~/ask.sh')
  await use()
  await question.getByRole('button', { name: 'Not now' }).click()
  await onScreen(page, 'The user did not allow this')
  await page.keyboard.press('Enter')

  await use()
  await question.waitFor()
  await app.close()
  const again = await launch(sb, env)
  ;({ app, page } = again)
  errors.push(...again.errors)
  await onScreen(page, 'No Skanda window is open')
  await page.keyboard.press('Enter')

  await use()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Allow for this chat' }).click()
  await onScreen(page, 'folder')
  await page.keyboard.press('Enter')
  await use()
  await onScreen(page, 'folder')
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'asked once for each chat')
  await page.keyboard.press('Enter')
})

test('endless output can be interrupted and does not pile up', { skip }, async () => {
  await run('yes')
  await onScreen(page, 'y\ny\ny')
  // At most the main process's 2 MiB of unacknowledged output plus one whole replay (4 MiB),
  // which the core sends in one piece after dropping a slow stream.
  let owed = 0
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100)
    owed = Math.max(owed, await page.evaluate(() => window.__test.report().owed))
  }
  assert.ok(owed <= (2 + 4 + 1) << 20, `${owed} bytes waiting to be drawn`)
  const pressed = Date.now()
  await page.keyboard.press('Control+C')
  await run('echo stopped-now')
  await onScreen(page, 'stopped-now\n')
  assert.ok(Date.now() - pressed < 3000, 'Ctrl+C was not felt')
})

const save = (entry) => page.evaluate((e) => window.app.request('quick.save', e), entry)
const pick = async (name) => {
  await page.keyboard.press('Control+Shift+K')
  await page.keyboard.type(name)
  await page.locator('.sw .hrow.on .kind', { hasText: 'Saved' }).waitFor()
  await page.keyboard.press('Enter')
}

test('a saved git status runs at the prompt of its folder', { skip }, async () => {
  const folder = join(sb.main, '2048_Game')
  await run(`cd ${folder} && git init -q . && clear`)
  await page.locator('#topline .path', { hasText: '2048_Game' }).waitFor()
  assert.equal((await save({ name: 'status', text: 'git status', folder, run: true })).ok, true)
  await pick('status')
  await onScreen(page, 'No commits yet')
})

test('three lines reach an agent that marks pastes as one message', { skip }, async () => {
  const bin = join(sb.home, 'bin')
  const got = join(sb.home, 'got')
  const sent = '\x1b[200~one\rtwo\rthree\x1b[201~\r'
  mkdirSync(bin, { recursive: true })
  // Stands in for Claude Code: asks for marked pastes, and keeps what it is given.
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nstty raw -echo\nprintf '\\033[?2004hready'\nhead -c ${sent.length} >'${got}'\nprintf '\\033[?2004l'\nstty sane\n`, { mode: 0o755 })
  await run(`clear && export PATH=${bin}:$PATH && claude`)
  await onScreen(page, 'ready')
  assert.equal((await save({ name: 'review', text: 'one\ntwo\nthree', run: true })).ok, true)
  await pick('review')
  await waitFor(() => existsSync(got) && readFileSync(got, 'utf8').length === sent.length, 'the message')
  assert.equal(readFileSync(got, 'utf8'), sent)
})

test('an account made in Settings is the one its agent and new chats get', { skip }, async () => {
  const before = await page.evaluate(() => window.__test.view().current)
  const bin = join(sb.home, 'bin')
  mkdirSync(bin, { recursive: true })
  // Stands in for Claude Code: says which account it was started with.
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "account:${CLAUDE_CONFIG_DIR##*/}:"\nread -r line\n', { mode: 0o755 })
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await page.keyboard.press('Control+,')
  await settings.getByRole('button', { name: 'Add an account' }).click()
  await page.keyboard.type('Work')
  await page.keyboard.press('Enter')
  await settings.waitFor({ state: 'detached' })
  await page.locator('#topline .acct', { hasText: 'Work' }).waitFor()
  const [{ id }] = await page.evaluate(() => window.__test.view().core.accounts.list)
  await onScreen(page, `account:${id}:`)
  const opened = [await page.evaluate(() => window.__test.view().current)]

  // Chosen for new chats, and nothing of it in the shell itself.
  await page.keyboard.press('Control+,')
  await settings.getByLabel('Claude Code in new chats').selectOption('Work')
  await page.waitForFunction((id) => window.__test.view().core.accounts.chosen.claude === id, id)
  await page.keyboard.press('Escape')
  await page.locator('.newchat').click()
  await page.waitForFunction((b) => window.__test.view().current !== b, opened[0])
  opened.push(await page.evaluate(() => window.__test.view().current))
  await run('echo "shell:$CLAUDE_CONFIG_DIR:" && claude')
  await onScreen(page, 'shell::')
  await onScreen(page, `account:${id}:`)
  for (const chat of opened) await page.evaluate((chat) => window.app.request('chat.close', { chat, force: true }), chat)
  await page.waitForFunction((b) => window.__test.view().current === b, before)
})

test('leaving the shell removes the chat', { skip }, async () => {
  await run('exit')
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
})

test('no console errors, and the core stops when asked', { skip }, async () => {
  assert.deepEqual(errors, [])
  const core = await coreClient(sb.socket)
  await core.request('core.shutdown', { force: true })
  core.close()
  await waitFor(() => !shellsOfCore().core, 'the core to leave')
})
