/**
 * Installs the .dmg of a folder with install.sh, opens the app the way the Finder does,
 * runs commands in it, closes it, opens it again and checks that the chat went on.
 * It uses the real Applications folder and the real profile, so it is meant for CI.
 * Usage: node try-mac.mjs <folder with packages> <picture folder>
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin' || !process.env.CI) throw new Error('only for a Mac in CI: it changes the real profile')
const here = dirname(fileURLToPath(import.meta.url))
const { _electron } = createRequire(join(here, '../window/package.json'))('playwright-core')
const [files, shots] = process.argv.slice(2).map((path) => resolve(path))
const app = '/Applications/Skanda.app'
const program = join(app, 'Contents/MacOS/Skanda')
const proof = join(homedir(), 'skanda-proof')

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const pids = (pattern) => spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
const core = () => pids(`^${join(app, 'Contents/Resources/core')}`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(check, what, timeout = 30000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`timed out waiting for ${what}`)
}
const picture = (name) => spawnSync('screencapture', ['-x', join(shots, `${name}.png`)], { stdio: 'inherit' })

console.log(execFileSync('sh', [join(here, '../install.sh')], { encoding: 'utf8', env: { ...process.env, SKANDA_FILES: files } }))
console.log('processor:', run('lipo', '-archs', program), '/ core:', run('lipo', '-archs', join(app, 'Contents/Resources/core')))
console.log('needs macOS', run('defaults', 'read', join(app, 'Contents/Info'), 'LSMinimumSystemVersion'))
run('codesign', '--verify', '--deep', '--strict', app)

// As from the Finder: no terminal, and none of this script's environment.
// macOS looks through a program the first time it runs, so this start is the slowest one.
const began = Date.now()
const after = () => `${((Date.now() - began) / 1000).toFixed(1)} s`
const asking = () => pids(`^${join(app, 'Contents/Resources/core')} --print-socket`)
const socket = join(run('getconf', 'DARWIN_USER_TEMP_DIR'), `skanda-${process.getuid()}`, 'core.sock')
run('open', app)
await until(() => pids(`^${program}`).length, 'the app')
console.log('the app runs after', after())
await until(() => asking().length || existsSync(socket), 'the first run of the core')
console.log('the core is asked for its address after', after())
await until(() => existsSync(socket), 'the core')
console.log('the core listens after', after())
await sleep(3000)
assert.ok(pids(`^${program}`).length, 'the app closed by itself')
picture('mac-first')
run('osascript', '-e', 'quit app "Skanda"')
await until(() => !pids(`^${program}`).length, 'the app to quit')
const first = core()
assert.equal(first.length, 1, 'the core did not outlive the window')

/** Opens the installed app so that its page can be driven. */
async function open() {
  const electron = await _electron.launch({ executablePath: program, args: [], colorScheme: null, timeout: 30000 })
  const page = await electron.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  return { electron, page, errors }
}
const type = async (page, text) => {
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}
const written = async (text) => {
  await until(() => existsSync(proof) && readFileSync(proof, 'utf8').includes(text), text)
  const all = readFileSync(proof, 'utf8').trim()
  rmSync(proof)
  return all
}

rmSync(proof, { force: true })
let { electron, page, errors } = await open()
await electron.evaluate(({ dialog }, path) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
}, homedir())
const choose = page.getByRole('button', { name: 'Choose folder…' })
await choose.click()
await page.getByRole('heading', { name: 'No open chats' }).waitFor()
await page.keyboard.press('Enter')
await page.locator('.xterm').first().waitFor()
await sleep(3000)
await type(page, `kept=yes; echo "$0 $TERM $LANG works" > ${proof}`)
console.log('shell:', await written('works'))
await type(page, 'sw_vers; uname -m')
await sleep(1000)
picture('mac-chat')

// ⌘N opens a second chat, ⌘W closes it.
const tabs = () => page.locator('.xterm').count()
await page.keyboard.press('Meta+n')
await sleep(3000)
await type(page, `echo "second [$kept]" > ${proof}`)
assert.equal(await written('second'), 'second []', '⌘N did not open another shell')
picture('mac-second-chat')
await page.keyboard.press('Meta+w')
await sleep(1500)
console.log('terminals after ⌘W:', await tabs())
await electron.close()
assert.deepEqual(errors, [])
assert.deepEqual(core(), first, 'the core did not go on after closing')

;({ electron, page, errors } = await open())
await page.locator('.xterm').first().waitFor()
await sleep(2000)
await type(page, `echo "again [$kept]" > ${proof}`)
assert.equal(await written('again'), 'again [yes]', 'the chat did not go on')
await electron.close()
assert.deepEqual(errors, [])
console.log('all good')
