/**
 * Terminal colours, theme files and the font: the built app against the fake core, and once against the real one
 * for a file beside a terminal. Steps run in order on one window. The file dialog is answered for the user.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, onScreen, realCore, resize, root, startDisplay, waitFor } from './harness.mjs'

const fixtures = join(root, 'test/unit/fixtures/themes')
/** A font of the system, given another name of the same length, so that the test alone installs and removes it. */
const SOURCE = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'
const FONT = 'Skanda Test Mono'
const noFont = !existsSync(SOURCE) && 'DejaVu Sans Mono is not installed'

let sb, shelf, display, env, app, page, errors, core, fontFile

/** Nothing went wrong in the page. A busy computer makes Chromium say its own queue was late. */
const quiet = () => assert.deepEqual(errors.filter((e) => !e.includes('task queue exceeded')), [])

function installFont() {
  const bytes = readFileSync(SOURCE)
  for (const [from, to] of [['DejaVu Sans Mono', FONT], ['DejaVuSansMono', 'SkandaTestMono']]) {
    // Names are stored as one byte a letter and as two, the high one first.
    for (const write of [(s) => Buffer.from(s, 'latin1'), (s) => Buffer.from(s, 'utf16le').swap16()]) {
      for (let at = 0; (at = bytes.indexOf(write(from), at)) >= 0; ) write(to).copy(bytes, at)
    }
  }
  const folder = join(sb.home, '.local/share/fonts')
  mkdirSync(folder, { recursive: true })
  fontFile = join(folder, 'skanda-test.ttf')
  writeFileSync(fontFile, bytes)
}

async function start() {
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
}

async function ready(options) {
  sb = makeSandbox()
  if (!noFont) installFont()
  env = appEnv(sb, display, options)
  await start()
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
}

async function stop() {
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
}

before(async () => {
  shelf = makeSandbox()
  display = await startDisplay(shelf)
  await ready()
})

after(async () => {
  await stop()
  display?.stop()
  await cleanUp(shelf)
})

const view = (pick) => page.evaluate(`window.__test.view().${pick}`)
const current = () => view('current')
const settings = () => page.getByRole('dialog', { name: 'Settings' })
const openSettings = async () => {
  await page.keyboard.press('Control+,')
  await settings().waitFor()
}
const closeSettings = async () => {
  await page.keyboard.press('Escape')
  await settings().waitFor({ state: 'detached' })
}
const list = (side) => page.getByLabel(`${side} terminal colours`)
const chats = () => core.request('test.chats')
/** What each terminal of these chats is drawn with. */
const options = (ids, pick) => page.evaluate(([all, p]) => all.map((id) => window.__test.terminal(id).options[p]), [ids, pick])
const themes = (ids) => options(ids, 'theme')
const css = (selector, property) => page.locator(selector).first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property)
const size = (id) => page.evaluate((i) => window.__test.size(i), id)
const cell = () =>
  page.evaluate(() => {
    const term = window.__test.terminal()
    const box = term.element.querySelector('.xterm-screen').getBoundingClientRect()
    return { width: box.width / term.cols, height: box.height / term.rows }
  })
const sizesAgree = (ids) =>
  waitFor(async () => {
    const all = await chats()
    const mine = await Promise.all(ids.map(async (id) => [all.find((c) => c.id === id).size.join(), await size(id)]))
    return mine.every(([core, term]) => core === `${term.cols},${term.rows}`)
  }, 'the shells to have the size of their terminals')
const opens = async (key) => {
  const old = await current()
  await page.keyboard.press(key)
  await page.waitForFunction((o) => ![o, null].includes(window.__test.view().current), old)
  await onScreen(page, '$')
  return current()
}
const answers = (path) => app.evaluate(({ dialog }, p) => void (dialog.showOpenDialog = async () => ({ canceled: !p, filePaths: p ? [p] : [] })), path)
const imports = async (path, said) => {
  await answers(path)
  await settings().getByRole('button', { name: 'Import…' }).click()
  await settings().getByRole('status').filter({ hasText: said }).waitFor()
}
const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('prefs') ?? '{}'))

let first, second, third
const all = () => [first, second, third]

test('with no choice made, every colour is as before', async () => {
  first = await opens('Enter')
  second = await opens('Control+Shift+D')
  third = await opens('Control+Shift+E')
  await openSettings()
  await settings().getByRole('button', { name: 'Dark', exact: true }).click()
  await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches)
  assert.equal(await list('Dark').inputValue(), '')
  assert.equal(await list('Light').inputValue(), '')
  await closeSettings()
  for (const theme of await themes(all())) {
    assert.deepEqual([theme.background, theme.foreground, theme.cursor, theme.selectionBackground, theme.red], ['#0e1319', '#dbe1e6', '#f3ad6c', '#34465a', '#f0a18c'])
  }
  assert.equal(await page.locator('#terms.paletted').count(), 0)
  assert.equal((await page.locator('#terms').getAttribute('style')) ?? '', '')
})

test('a palette changes all open terminals and panes at once', async () => {
  const chrome = async () => [await css('#main', 'background-color'), await css('#topline', 'background-color'), await css('#side, #titlebar', 'color')]
  const before = await chrome()
  await openSettings()
  // The light one is its own choice, and changes nothing while the window is dark.
  await list('Light').selectOption('Catppuccin Latte')
  assert.equal((await themes([first]))[0].background, '#0e1319')
  // By keyboard: the lists are the system's own.
  await list('Dark').focus()
  await page.keyboard.type('Dracula')
  await page.waitForFunction(() => window.__test.view().palettes.dark === 'Dracula')
  assert.deepEqual((await themes(all())).map((t) => t.background), ['#282a36', '#282a36', '#282a36'])
  await closeSettings()
  assert.equal(await css('#terms', 'background-color'), 'rgb(40, 42, 54)')
  assert.deepEqual(await chrome(), before, 'the sidebar and the title bar stay as they are')
  assert.deepEqual((await options(all(), 'minimumContrastRatio')), [3, 3, 3])
  await openSettings()
  await settings().getByRole('button', { name: 'Light', exact: true }).click()
  await page.waitForFunction(() => window.__test.terminal().options.theme.background === '#eff1f5')
  assert.deepEqual((await themes(all())).map((t) => t.background), ['#eff1f5', '#eff1f5', '#eff1f5'])
  await settings().getByRole('button', { name: 'Dark', exact: true }).click()
  await page.waitForFunction(() => window.__test.terminal().options.theme.background === '#282a36')
  await closeSettings()
})

test('an imported Ghostty theme matches its source colours', async () => {
  await openSettings()
  await imports(join(fixtures, 'catppuccin-mocha'), 'catppuccin-mocha is now the dark terminal colours.')
  assert.equal(await list('Dark').inputValue(), 'catppuccin-mocha')
  for (const theme of await themes(all())) {
    assert.deepEqual(
      [theme.background, theme.foreground, theme.cursor, theme.cursorAccent, theme.selectionBackground, theme.selectionForeground],
      ['#1e1e2e', '#cdd6f4', '#f5e0dc', '#11111b', '#353749', '#cdd6f4'],
    )
    assert.deepEqual([theme.black, theme.red, theme.white, theme.brightBlack, theme.brightWhite], ['#45475a', '#f38ba8', '#a6adc8', '#585b70', '#bac2de'])
  }
})

test('an imported Warp theme matches its source colours, and is listed by its background', async () => {
  await imports(join(fixtures, 'warp-solarized_light.yaml'), 'warp-solarized_light is now the light terminal colours.')
  assert.ok((await list('Light').locator('option').allTextContents()).includes('warp-solarized_light'))
  assert.ok(!(await list('Dark').locator('option').allTextContents()).includes('warp-solarized_light'))
  await imports(join(fixtures, 'warp-dracula.yaml'), 'warp-dracula is now the dark terminal colours.')
  for (const theme of await themes(all())) {
    assert.deepEqual(
      [theme.background, theme.foreground, theme.cursor, theme.black, theme.blue, theme.white, theme.brightBlack, theme.brightBlue],
      ['#282a36', '#f8f8f2', '#bd93f9', '#000000', '#bd93f9', '#bbbbbb', '#555555', '#caa9fa'],
    )
  }
  // The same name again gets a number.
  await imports(join(fixtures, 'warp-dracula.yaml'), 'warp-dracula 2 is now')
  await settings().getByRole('button', { name: 'Remove warp-dracula 2' }).click()
  await list('Dark').selectOption('warp-dracula')
})

test('a broken file says so and changes nothing', async () => {
  const before = [await kept(), await themes(all())]
  const broken = join(sb.dir, 'broken')
  writeFileSync(broken, 'background = #101010\nforeground = very white\n')
  await imports(broken, 'broken was not imported. Line 2: “very white” is not a colour like #1a2b3c.')
  writeFileSync(`${broken}.yaml`, 'background: "#101010"\nforeground: "#f0f0f0"\n')
  await imports(`${broken}.yaml`, 'broken.yaml was not imported. It has no black,')
  writeFileSync(broken, 'x'.repeat(70 * 1024))
  await imports(broken, 'It is larger than 64 KiB')
  // Closing the dialog of files is not an import.
  await answers(null)
  await settings().getByRole('button', { name: 'Import…' }).click()
  assert.deepEqual([await kept(), await themes(all())], before)
  await closeSettings()
})

test('after a restart the choice and the imported themes are there', async () => {
  quiet()
  await app.close()
  await start()
  await onScreen(page, '$')
  assert.equal((await themes([await current()]))[0].background, '#282a36')
  assert.equal((await themes([await current()]))[0].blue, '#bd93f9')
  await openSettings()
  assert.equal(await list('Dark').inputValue(), 'warp-dracula')
  assert.equal(await list('Light').inputValue(), 'warp-solarized_light')
  // Removing the one in use leaves the app's own colours.
  await settings().getByRole('button', { name: 'Remove warp-dracula' }).click()
  assert.equal(await list('Dark').inputValue(), '')
  assert.equal((await themes([await current()]))[0].background, '#0e1319')
  assert.equal(await page.locator('#terms').getAttribute('style'), '')
  assert.deepEqual((await kept()).themes.map((t) => t.name), ['catppuccin-mocha', 'warp-solarized_light'])
  await closeSettings()
})

const family = (name) => `"${name}", "JetBrains Mono Variable", "Symbols Nerd Font Mono", "JetBrainsMono Nerd Font Mono", monospace`
const BUNDLED = '"JetBrains Mono Variable", "Symbols Nerd Font Mono", "JetBrainsMono Nerd Font Mono", monospace'
const shown = () => page.evaluate(() => window.__test.report().onScreen)
/** The tab of a chat, by its key. In a split folder the chat takes the pane with the keyboard. */
const visit = async (id) => {
  await page.keyboard.press(`Control+${all().indexOf(id) + 1}`)
  await page.waitForFunction((i) => window.__test.view().current === i && !!window.__test.terminal(i), id)
}
let usual, usualRows

test('a font of the computer: every terminal is measured again, hidden ones too', { skip: noFont }, async () => {
  // Each of them on screen once, so that each has a terminal; the first is then hidden behind its tab.
  await visit(first)
  await visit(third)
  assert.deepEqual(await shown(), [second, third])
  usual = await cell()
  usualRows = (await size(third)).rows
  await openSettings()
  await settings().getByLabel('Installed fonts').selectOption(FONT)
  assert.deepEqual(await options(all(), 'fontFamily'), [family(FONT), family(FONT), family(FONT)])
  await closeSettings()
  // DejaVu's lines are lower than those of the bundled font, so more of them fit.
  await waitFor(async () => (await cell()).height < usual.height, 'cells of the new font')
  await sizesAgree(await shown())
  assert.ok((await size(third)).rows > usualRows, 'the shell has more rows')
  const changed = await cell()
  await visit(first)
  await waitFor(async () => (await cell()).height === changed.height, 'the hidden terminal to have the new cells')
  await sizesAgree([first])
  await visit(third)
})

test('a typed name is used when installed; another says so and the bundled font shows', { skip: noFont }, async () => {
  await openSettings()
  const name = settings().getByLabel('Font name')
  await name.fill('No Such Mono')
  await name.press('Enter')
  await settings().getByText('No Such Mono is not installed. The bundled font shows instead.').waitFor()
  assert.deepEqual(await options([third], 'fontFamily'), [BUNDLED])
  await name.fill('DejaVu Serif')
  await name.press('Enter')
  await settings().getByText(/DejaVu Serif is not (a monospace font|installed)/).waitFor()
  await name.fill(FONT)
  await name.press('Enter')
  assert.deepEqual(await options([third], 'fontFamily'), [family(FONT)])
  assert.equal((await kept()).font, FONT)
  // Only the list of fonts is allowed to the page, nothing else.
  const state = (permission) => page.evaluate(async (p) => (await navigator.permissions.query({ name: p })).state, permission)
  assert.deepEqual([await state('local-fonts'), await state('geolocation'), await state('notifications')], ['granted', 'denied', 'denied'])
  await closeSettings()
})

test('a font that is later removed falls back to the bundled one', { skip: noFont }, async () => {
  quiet()
  await app.close()
  await start()
  await onScreen(page, '$')
  assert.equal((await options([await current()], 'fontFamily'))[0], family(FONT), 'the font is there after a restart')
  await app.close()
  rmSync(fontFile)
  await start()
  await onScreen(page, '$')
  assert.equal((await options([await current()], 'fontFamily'))[0], BUNDLED)
  await waitFor(async () => (await cell()).height === usual.height, 'cells of the bundled font')
  await sizesAgree(await shown())
  await openSettings()
  await settings().getByText(`${FONT} is not installed. The bundled font shows instead.`).waitFor()
  await closeSettings()
  quiet()
})

/** The file panes are read and saved by the real core, which the fake one does not do. */
test('a file beside a terminal takes the palette too', { skip: !existsSync(realCore) && 'core/target/release/core is not built' }, async () => {
  await stop()
  await ready({ core: realCore, shell: '/bin/bash' })
  const folder = join(sb.main, 'app')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'main.js'), '// a note\nconst answer = "yes"\n')
  try {
    await page.evaluate((cwd) => window.app.request('folder.open', { path: cwd, cols: 80, rows: 24 }).then((r) => r.result.id), folder)
    await page.locator('.row, .tab').filter({ hasText: /./ }).first().click()
    await page.waitForFunction(() => window.__test.view().current !== null)
    await page.keyboard.press('Control+Shift+L')
    await page.locator('#files .tree button').filter({ hasText: 'main.js' }).click()
    await page.locator('.cm-content').getByText('// a note').waitFor()
    const colours = async () => [
      await css('.pane.file', 'background-color'),
      await css('.cm-content', 'color'),
      await css('.cm-content .tok-keyword', 'color'),
      await css('.cm-content .tok-string', 'color'),
    ]
    await openSettings()
    await settings().getByRole('button', { name: 'Dark', exact: true }).click()
    await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches)
    const own = await colours()
    // The app's own: the pane, the text, and the palette's magenta and green.
    assert.deepEqual(own, ['rgb(14, 19, 25)', 'rgb(238, 241, 243)', 'rgb(206, 172, 221)', 'rgb(150, 208, 169)'])
    await list('Dark').selectOption('Dracula')
    // Dracula's background, text, magenta and green.
    assert.deepEqual(await colours(), ['rgb(40, 42, 54)', 'rgb(248, 248, 242)', 'rgb(255, 121, 198)', 'rgb(80, 250, 123)'])
    await list('Dark').selectOption('')
    assert.deepEqual(await colours(), own)
    await closeSettings()
  } finally {
    // With a shell at work the window would ask before it closes.
    for (const c of (await core.request('state.get')).chats) await core.request('chat.close', { chat: c.id, force: true }).catch(() => {})
  }
})
