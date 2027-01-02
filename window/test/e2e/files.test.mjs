/**
 * Files in a pane beside the terminal: the built app against the real core, which
 * holds the rules for what may be read and saved. Steps run in order on one window.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, onScreen, realCore, resize, startDisplay, waitFor } from './harness.mjs'

const skip = !existsSync(realCore) && 'core/target/release/core is not built'

let sb, display, env, app, page, errors, core, folder

const README = '# Notes\n\nThe colour is red.\n\n<script>document.title = "ran"</script>\n\n- [x] done\n\n| a | b |\n|---|---|\n|   | 2 |\n\n[web](https://example.com) [bad](javascript:alert(1)) <b>bold</b> &amp; **strong**\n'
const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
const file = (name) => join(folder, name)
const disk = (name) => readFileSync(file(name), 'utf8')

/** A stand-in for an agent, which reports what each line typed into it says, as in the core's tests. */
const AGENT = `#!/bin/sh
hook=$(sed 's/.*"command":"\\([^"]*\\)".*/\\1/' "$2")
echo "agent in $PWD"
while read -r event session; do
  [ "$event" = quit ] && exit
  printf '{"hook_event_name":"%s","session_id":"%s","cwd":"%s","prompt":"x"}' "$event" "$session" "$PWD" | sh -c "$hook"
done
`

before(async () => {
  if (skip) return
  sb = makeSandbox()
  folder = join(sb.main, 'app')
  for (const f of ['src', 'target']) mkdirSync(file(f), { recursive: true })
  writeFileSync(file('README.md'), README)
  writeFileSync(file('src/main.rs'), 'fn main() {\n    let answer = 42;\n}\n')
  writeFileSync(file('.gitignore'), 'target/\n*.log\n')
  writeFileSync(file('debug.log'), 'noise\n')
  writeFileSync(file('image.bin'), Buffer.from([1, 0, 2]))
  writeFileSync(file('win.txt'), 'one\r\ntwo\r\n')
  writeFileSync(join(sb.home, 'secret.txt'), 'the secret\n')
  symlinkSync(join(sb.home, 'secret.txt'), file('outside'))
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'first')
  mkdirSync(join(sb.home, 'bin'))
  writeFileSync(join(sb.home, 'bin/claude'), AGENT, { mode: 0o755 })
  appendFileSync(join(sb.home, '.bashrc'), `PATH='${join(sb.home, 'bin')}':$PATH\n`)
  display = await startDisplay(sb)
  env = appEnv(sb, display, { core: realCore, shell: '/bin/bash' })
  await start()
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
})

after(async () => {
  if (skip) return
  // With an agent at work the window would ask before it closes.
  for (const c of (await core?.request('state.get'))?.chats ?? []) await core.request('chat.close', { chat: c.id, force: true }).catch(() => {})
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

async function start() {
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
}

const view = (pick) => page.evaluate(`window.__test.view().${pick}`)
const current = () => view('current')
const chat = async (id) => (await core.request('state.get')).chats.find((c) => c.id === id)
const pane = (name) => page.locator(`.pane.file[data-file$="/${name}"]`)
const editor = (name) => pane(name).locator('.cm-content')
/** The text of the editor of a file, as it is drawn. */
const shows = (name, words, timeout = 5000) =>
  page.waitForFunction(([n, w]) => document.querySelector(`.pane.file[data-file$="/${n}"] .cm-content`)?.innerText.includes(w), [name, words], { timeout })
const dirty = (name, is = true) => pane(name).locator('header .unsaved').waitFor({ state: is ? 'visible' : 'detached' })
const saved = (name, text) => waitFor(() => existsSync(file(name)) && disk(name) === text, `${name} to hold ${JSON.stringify(text)}`)
const focused = () => page.evaluate(() => {
  const at = document.activeElement
  // The name of a file means that its text has the keyboard, not only something in its pane.
  if (at.matches('.cm-content, .rendered')) return at.closest('.pane.file').dataset.file.split('/').pop()
  return at.closest('#files') ? 'files' : at.className
})
const dialog = () => page.getByRole('dialog', { name: 'Unsaved changes' })
const row = () => page.evaluate(() => document.activeElement.querySelector('.nm')?.textContent)
/** Goes through the list with the arrows until `name` has the keyboard. */
async function walkTo(name) {
  // A file that has just been written again shows with the next look at the folder.
  await page.waitForFunction((n) => [...document.querySelectorAll('#files .tree .nm')].some((e) => e.textContent === n), name)
  await page.waitForFunction(() => document.activeElement?.closest('#files .tree'))
  await page.keyboard.press('Home')
  for (let i = 0; i < 40 && (await row()) !== name; i++) await page.keyboard.press('ArrowDown')
  assert.equal(await row(), name)
}
/** Opens a file of the folder by keys alone. */
async function open(name) {
  if (!(await page.locator('#files').count())) await page.keyboard.press('Control+Shift+L')
  else if ((await focused()) !== 'files') await page.keyboard.press('Control+Shift+L')
  await walkTo(name)
  await page.keyboard.press('Enter')
  await pane(name).waitFor()
}
/** Puts the cursor at the end of a line and types there. */
async function typeAtLine(line, words) {
  await page.keyboard.press('Control+Home')
  for (let i = 1; i < line; i++) await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type(words)
}
const terminal = (words) => onScreen(page, words)
const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name.split('/').pop()))
const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())

let first

test('a start without a file loads nothing of the editor', { skip }, async () => {
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => /\$\s*$/m.test(window.__test.screen()))
  first = await current()
  await page.keyboard.type('cd app\n')
  await waitFor(async () => (await chat(first)).folder === folder, 'the chat to be in the folder')
  assert.deepEqual((await loaded()).filter((n) => /^(documents|Editor|Files)-/.test(n)), [])
  assert.equal(await page.locator('#files, .pane').count(), 0, 'the list is closed by default')
})

test('the list shows the folder, level by level, with ignored files dimmed', { skip }, async () => {
  await page.keyboard.press('Control+Shift+L')
  await walkTo('.git')
  const names = await page.locator('#files .tree button .nm').allTextContents()
  assert.deepEqual(names, ['.git', 'src', 'target', '.gitignore', 'debug.log', 'image.bin', 'outside', 'README.md', 'win.txt'])
  assert.deepEqual(await page.locator('#files .tree button.ignored .nm').allTextContents(), ['.git', 'target', 'debug.log'])
  await walkTo('src')
  await page.keyboard.press('ArrowRight')
  await page.locator('#files .tree button', { hasText: 'main.rs' }).waitFor()
  await page.keyboard.press('ArrowRight')
  assert.equal(await row(), 'main.rs')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await row(), 'src')
  await page.keyboard.press('ArrowLeft')
  await page.locator('#files .tree button', { hasText: 'main.rs' }).waitFor({ state: 'detached' })
  // One that comes shows by itself.
  writeFileSync(file('new.txt'), '')
  await page.locator('#files .tree button', { hasText: 'new.txt' }).waitFor({ timeout: 4000 })
  rmSync(file('new.txt'))
  await page.keyboard.press('Escape')
  await page.locator('#files').waitFor({ state: 'detached' })
  assert.match(await focused(), /xterm/)
})

test('a file is opened, changed and saved with the keyboard alone', { skip }, async () => {
  await open('README.md')
  await shows('README.md', 'The colour is red.')
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be in the file')
  // Beside the terminal, which keeps the tabs and the path.
  assert.equal(await current(), first)
  assert.deepEqual(await page.evaluate(() => window.__test.report().onScreen), [first])
  const [term, beside] = [await page.locator('.term:visible').boundingBox(), await pane('README.md').boundingBox()]
  assert.ok(term.x + term.width <= beside.x + 2, 'the terminal is at the left of the file')
  assert.equal(await dirty('README.md', false), undefined)
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
  await page.keyboard.type('blue.')
  await dirty('README.md')
  assert.equal(disk('README.md'), README, 'nothing is written before a save')
  await page.keyboard.press('Control+S')
  await saved('README.md', README.replace('red', 'blue'))
  await dirty('README.md', false)
  assert.match(git('diff', 'README.md'), /\+The colour is blue\./)
  // Undo reaches back over the save.
  await page.keyboard.press('Control+Z')
  await shows('README.md', 'The colour is red.')
  await dirty('README.md')
  await page.keyboard.press('Control+Y')
  await dirty('README.md', false)
})

test('the editor keeps its keys, and there is a key out of it', { skip }, async () => {
  // Ctrl+Shift and an arrow selects a word here, and goes to no pane.
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Control+Shift+ArrowRight')
  await page.keyboard.press('Control+Shift+ArrowRight')
  assert.equal(await focused(), 'README.md')
  assert.equal(await page.evaluate(() => getSelection().toString()), '# Notes')
  await page.keyboard.press('Control+F')
  await page.locator('.cm-search input[name=search]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.cm-search').waitFor({ state: 'detached' })
  await page.keyboard.press('Control+Shift+J')
  await waitFor(async () => /xterm/.test(await focused()), 'the keyboard to be in the terminal')
  await page.keyboard.type('echo in-the-shell\n')
  await terminal('\nin-the-shell')
  // And back with the arrows, which in a terminal go between panes.
  await page.keyboard.press('Control+Shift+ArrowRight')
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be in the file again')
  // A click into the terminal takes it back, and it stays there.
  await page.locator('.term:visible').click()
  await page.waitForTimeout(200)
  assert.match(await focused(), /xterm/)
  assert.equal((await view('layouts[0].at')).type, 'chat')
  // A menu or a dialog gives it back to the pane that had it.
  await editor('README.md').click()
  await page.keyboard.press('Control+,')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  await page.keyboard.press('Escape')
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be in the file after the settings')
})

test('a change on disk to a file without edits shows within 2 s', { skip }, async () => {
  writeFileSync(file('README.md'), README.replace('red', 'green'))
  await shows('README.md', 'The colour is green.', 2000)
  // As many programs save: a new file put in place of the old one.
  writeFileSync(file('.new'), README.replace('red', 'black'))
  renameSync(file('.new'), file('README.md'))
  await shows('README.md', 'The colour is black.', 2000)
  await dirty('README.md', false)
  assert.equal(await page.locator('.trouble').count(), 0)
})

test('with edits there is a warning instead, and neither side is lost', { skip }, async () => {
  await typeAtLine(3, ' Mine.')
  await dirty('README.md')
  const theirs = README.replace('red', 'white')
  writeFileSync(file('README.md'), theirs)
  const warning = pane('README.md').getByRole('alert')
  await warning.getByText('This file changed on disk.').waitFor({ timeout: 2000 })
  await shows('README.md', 'black. Mine.')
  // A save does not go over what is there.
  await editor('README.md').click()
  await page.keyboard.press('Control+S')
  await page.waitForTimeout(1200)
  assert.equal(disk('README.md'), theirs)
  await dirty('README.md')
  await warning.getByRole('button', { name: 'Load from disk' }).click()
  await shows('README.md', 'The colour is white.')
  await warning.waitFor({ state: 'detached' })
  await dirty('README.md', false)
  // The edits come back with undo.
  await editor('README.md').click()
  await page.keyboard.press('Control+Z')
  await shows('README.md', 'black. Mine.')
  writeFileSync(file('README.md'), README)
  await warning.getByRole('button', { name: 'Save mine over it' }).click()
  await saved('README.md', README.replace('red.', 'black. Mine.'))
  await warning.waitFor({ state: 'detached' })
  await dirty('README.md', false)
})

test('a file that is deleted can be saved again', { skip }, async () => {
  const text = disk('README.md')
  rmSync(file('README.md'))
  const warning = pane('README.md').getByRole('alert')
  await warning.getByText('This file was deleted.').waitFor({ timeout: 2000 })
  await warning.getByRole('button', { name: 'Save it again' }).click()
  await saved('README.md', text)
  await warning.waitFor({ state: 'detached' })
  writeFileSync(file('README.md'), README)
  await shows('README.md', 'The colour is red.')
})

test('closing a pane with unsaved changes asks first', { skip }, async () => {
  await editor('README.md').click()
  await typeAtLine(1, ' kept')
  await page.keyboard.press('Control+Shift+P')
  await dialog().getByText('README.md has changes that are not saved.').waitFor()
  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'detached' })
  await shows('README.md', '# Notes kept')
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be back')
  // The button of the pane asks too.
  await pane('README.md').getByRole('button', { name: 'Close README.md' }).click()
  await dialog().getByRole('button', { name: 'Discard' }).click()
  await pane('README.md').waitFor({ state: 'detached' })
  assert.equal(disk('README.md'), README)
  assert.deepEqual(await view('files'), {})
  // Save is what Enter chooses.
  await open('README.md')
  await shows('README.md', '# Notes')
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be in the file')
  await typeAtLine(1, ' saved')
  await page.keyboard.press('Control+Shift+P')
  await dialog().waitFor()
  await page.keyboard.press('Enter')
  await pane('README.md').waitFor({ state: 'detached' })
  await saved('README.md', README.replace('# Notes', '# Notes saved'))
  writeFileSync(file('README.md'), README)
})

test('a save that fails says so and keeps the edits', { skip }, async () => {
  await open('win.txt')
  await waitFor(async () => (await focused()) === 'win.txt', 'the keyboard to be in the file')
  await typeAtLine(1, ' more')
  chmodSync(file('win.txt'), 0o444)
  await page.keyboard.press('Control+S')
  const warning = pane('win.txt').getByRole('alert')
  await warning.getByText('Not saved: This file is read-only.').waitFor()
  await dirty('win.txt')
  // Also when the pane is to close: it stays.
  await page.keyboard.press('Control+Shift+P')
  await dialog().getByRole('button', { name: 'Save' }).click()
  await dialog().waitFor({ state: 'detached' })
  await page.waitForTimeout(1200)
  await warning.getByText('Not saved').waitFor()
  await shows('win.txt', 'one more')
  chmodSync(file('win.txt'), 0o644)
  await editor('win.txt').click()
  await page.keyboard.press('Control+S')
  // The line endings of Windows stay.
  await saved('win.txt', 'one more\r\ntwo\r\n')
  await warning.waitFor({ state: 'detached' })
  assert.equal(statSync(file('win.txt')).mode & 0o777, 0o644)
})

test('a link that leads out of the folder is refused', { skip }, async () => {
  await open('outside')
  await pane('outside').getByText('This leads out of the folder.').waitFor()
  assert.equal(await page.getByText('the secret').count(), 0)
  // Also for the page itself: once in the main process, and once in the core.
  const ask = (path) => page.evaluate(([root, path]) => window.app.request('files.read', { root, path }), [folder, path])
  assert.equal((await ask(join(sb.home, 'secret.txt'))).code, 'invalid_params')
  assert.equal((await ask(`${folder}/../../../secret.txt`)).code, 'invalid_params')
  assert.equal((await ask(file('outside'))).code, 'refused')
  const elsewhere = await page.evaluate((home) => window.app.request('files.read', { root: home, path: `${home}/secret.txt` }), sb.home)
  assert.equal(elsewhere.code, 'refused')
  // One that is saved gives its place to the next.
  await open('image.bin')
  await pane('image.bin').getByText('This is not a text file.').waitFor()
  assert.equal(await page.locator('.pane.file').count(), 1)
})

test('Markdown shows formatted, and HTML in it as the text it is', { skip }, async () => {
  await open('README.md')
  await pane('README.md').getByRole('button', { name: 'Formatted' }).click()
  const formatted = pane('README.md').locator('.rendered')
  await formatted.getByRole('heading', { level: 1, name: 'Notes' }).waitFor()
  assert.match(await formatted.innerText(), /<script>document\.title = "ran"<\/script>/)
  assert.match(await formatted.innerText(), /<b>bold<\/b> & strong/)
  assert.equal(await formatted.locator('script, b, img, iframe').count(), 0)
  assert.notEqual(await page.title(), 'ran')
  assert.deepEqual(await formatted.locator('a').evaluateAll((all) => all.map((a) => a.getAttribute('href'))), ['https://example.com'])
  assert.deepEqual(await formatted.locator('td').allTextContents(), ['', '2'])
  assert.equal(await formatted.locator('input[type=checkbox]:checked').count(), 1)
  // It follows the file.
  writeFileSync(file('README.md'), README.replace('# Notes', '# News'))
  await formatted.getByRole('heading', { name: 'News' }).waitFor({ timeout: 2000 })
  writeFileSync(file('README.md'), README)
  await pane('README.md').getByRole('button', { name: 'Formatted' }).click()
  await shows('README.md', '# Notes')
})

test('edits stay when another chat is shown, and when their chat is closed', { skip }, async () => {
  await editor('README.md').click()
  await typeAtLine(1, ' held')
  // A chat of another folder has the screen to itself.
  await page.keyboard.press('Control+Shift+N')
  await page.waitForFunction((o) => window.__test.view().current !== o, first)
  await pane('README.md').waitFor({ state: 'detached' })
  await core.request('chat.close', { chat: await current(), force: true })
  await page.waitForFunction((f) => window.__test.view().current === f, first)
  await shows('README.md', '# Notes held')
  await dirty('README.md')
  // Another chat of the same folder takes the terminal's pane, and the file stays beside it.
  await page.keyboard.press('Control+Shift+D')
  await page.waitForFunction((o) => window.__test.view().current !== o, first)
  const second = await current()
  await shows('README.md', '# Notes held')
  await page.keyboard.press('Control+PageUp')
  await page.waitForFunction((f) => window.__test.view().current === f, first)
  // Closed from elsewhere, the chat goes; the file comes to the one that stays.
  await core.request('chat.close', { chat: first, force: true })
  await page.waitForFunction((s) => window.__test.view().current === s, second)
  await shows('README.md', '# Notes held')
  await dirty('README.md')
  // Also with no chat left: the edits wait for the next one.
  await core.request('chat.close', { chat: second, force: true })
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
  assert.equal(await page.evaluate((p) => window.__test.view().files[p].dirty, file('README.md')), true)
  await page.keyboard.press('Enter')
  await shows('README.md', '# Notes held')
  await dirty('README.md')
  assert.equal(disk('README.md'), README)
  first = await current()
})

test('closing the window with unsaved changes asks; Save all saves and closes', { skip }, async () => {
  await closeWindow()
  await dialog().getByRole('listitem').filter({ hasText: '~/Code/projects/app/README.md' }).waitFor()
  await dialog().getByRole('button', { name: 'Cancel' }).click()
  await dialog().waitFor({ state: 'detached' })
  await shows('README.md', '# Notes held')
  await closeWindow()
  const gone = app.waitForEvent('close')
  await dialog().getByRole('button', { name: 'Save all' }).click().catch(() => {})
  await gone
  assert.equal(disk('README.md'), README.replace('# Notes', '# Notes held'))
  writeFileSync(file('README.md'), README)
  assert.deepEqual(errors, [])
  // The pane is there again at the next start.
  await start()
  await shows('README.md', 'The colour is red.')
})

test('with agents at work both are asked about, and Cancel keeps the edits', { skip }, async () => {
  await page.locator('.term:visible').click()
  await page.keyboard.type(`cd ${folder} && claude\n`)
  await terminal('agent in ')
  await page.keyboard.type('UserPromptSubmit 11-aa\n')
  await waitFor(async () => (await chat(first)).status === 'working', 'the agent to work')
  await editor('README.md').click()
  await typeAtLine(1, ' busy')
  await closeWindow()
  await dialog().getByRole('button', { name: 'Discard' }).click()
  const agents = page.getByRole('dialog', { name: 'Close window' })
  await agents.getByRole('button', { name: 'Cancel' }).click()
  await agents.waitFor({ state: 'detached' })
  // Nothing was thrown away, and closing asks again.
  await shows('README.md', '# Notes busy')
  await closeWindow()
  await dialog().getByRole('button', { name: 'Discard' }).click()
  const gone = app.waitForEvent('close')
  await agents.getByRole('button', { name: 'Keep them running' }).click().catch(() => {})
  await gone
  assert.equal(disk('README.md'), README, 'discarded edits are not written')
  assert.deepEqual(errors, [])
  await start()
  await shows('README.md', 'The colour is red.')
})

test('in a chat with a separate copy, the list shows the copy', { skip }, async () => {
  await page.locator('.term:visible').click()
  await page.keyboard.press('Control+Shift+D')
  await page.waitForFunction((o) => window.__test.view().current !== o, first)
  await page.waitForFunction(() => /\$\s*$/m.test(window.__test.screen()))
  const second = await current()
  await page.keyboard.type('claude\n')
  await terminal('agent in ')
  await waitFor(async () => (await chat(second)).copy, 'the second agent to get a copy')
  const copy = (await chat(second)).copy.folder
  assert.match(copy, /\/copies\//)
  await open('README.md')
  // The pane of the folder's own file, which has no edits, now shows that of the copy.
  await page.locator(`.pane.file[data-file="${join(copy, 'README.md')}"]`).waitFor()
  await waitFor(async () => (await focused()) === 'README.md', 'the keyboard to be in the file')
  await typeAtLine(1, ' of the copy')
  await page.keyboard.press('Control+S')
  await waitFor(() => readFileSync(join(copy, 'README.md'), 'utf8').startsWith('# Notes of the copy'), 'the copy to be saved')
  assert.equal(disk('README.md'), README)
})

test('no errors on the page', { skip }, () => assert.deepEqual(errors.filter((e) => !e.includes('task queue exceeded')), []))
