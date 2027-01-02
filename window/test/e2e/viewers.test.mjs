/**
 * Pictures, PDFs, HTML files and diagrams in a pane: the built app against the real core. The hostile
 * files try to run scripts and to reach a server here, which must never hear of them.
 */
import assert from 'node:assert/strict'
import { randomFillSync } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, onScreen, realCore, resize, root, startDisplay, waitFor } from './harness.mjs'

const skip = !existsSync(realCore) && 'core/target/release/core is not built'

let sb, display, env, app, page, errors, core, folder, chat, server, port
/** Everything that reached the server: a connection alone is already too much. */
const reached = []

const file = (name) => join(folder, name)
const sample = (name) => join(root, 'test/e2e/fixtures', name)
const SVG = (inside, more = '') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="80"${more}>${inside}</svg>`
const FLOW = 'flowchart LR\n  A[Ask] --> B{Clear?}\n  B -->|yes| C[Work]\n  B -->|no| A\n'

/** A PDF with a line of text on each page, a web link on the first, and `filler` bytes that no page uses. */
function pdf(lines, filler = 0) {
  const parts = [Buffer.from('%PDF-1.7\n')]
  const places = []
  let size = parts[0].length
  const add = (...chunks) => {
    for (const c of chunks.map((c) => (typeof c === 'string' ? Buffer.from(c) : c))) {
      parts.push(c)
      size += c.length
    }
  }
  const object = (...body) => {
    places.push(size)
    add(`${places.length} 0 obj\n`, ...body, '\nendobj\n')
  }
  const kid = (i) => 5 + i * 2
  object('<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >> >>')
  object(`<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${kid(i)} 0 R`).join(' ')}] >>`)
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  object(`<< /Type /Annot /Subtype /Link /Rect [60 600 300 640] /Border [0 0 0] /A << /S /URI /URI (http://127.0.0.1:${port}/pdf-link) >> >>`)
  lines.forEach((line, i) => {
    const text = `BT /F1 24 Tf 72 700 Td (${line}) Tj ET`
    object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${kid(i) + 1} 0 R${i ? '' : ' /Annots [4 0 R]'} >>`)
    object(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  })
  if (filler) object(`<< /Length ${filler} >>\nstream\n`, randomFillSync(Buffer.alloc(filler)), '\nendstream')
  const start = size
  add(`xref\n0 ${places.length + 1}\n0000000000 65535 f \n`, ...places.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`))
  add(`trailer\n<< /Size ${places.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`)
  return Buffer.concat(parts)
}

/** A page that tries every way out it can. */
const hostile = () => {
  const url = (name) => `http://127.0.0.1:${port}/${name}`
  return `<!DOCTYPE html>
<html><head><title>Hostile</title>
<link rel="preconnect" href="${url('')}"><link rel="dns-prefetch" href="//link.skanda-test.invalid"><meta http-equiv="x-dns-prefetch-control" content="on">
<base href="${url('base/')}">
<meta http-equiv="refresh" content="0; url=${url('refresh')}">
<link rel="stylesheet" href="${url('sheet.css')}"><link rel="prefetch" href="${url('prefetch')}"><link rel="icon" href="${url('icon.png')}">
<style>@import url(${url('import.css')}); @font-face { font-family: f; src: url(${url('font.woff2')}) } body { background: rgb(1, 2, 3) url(${url('back.png')}); font-family: f } p { color: rgb(9, 99, 9) }</style>
<script>document.documentElement.dataset.ran = 'yes'; fetch('${url('fetch')}'); parent.postMessage('ran', '*')</script>
<script src="${url('script.js')}"></script></head>
<body onload="document.documentElement.dataset.ran = 'load'">
<p id="words">Words of the page</p>
<img src="${url('picture.png')}" onerror="document.documentElement.dataset.ran = 'error'">
<img id="inline" src="data:image/png;base64,${readFileSync(sample('small.png')).toString('base64')}">
<a id="out" href="${url('link')}" ping="${url('ping')}" style="display:block">a link</a>
<a id="top" href="${url('top')}" target="_top" style="display:block">a link for the whole window</a>
<a id="new" href="${url('new')}" target="_blank" style="display:block">a link for a new window</a>
<a id="script" href="javascript:document.documentElement.dataset.ran='link'" style="display:block">a script</a>
<a href="http://anchor.skanda-test.invalid/">a name</a>
<a id="down" href="data:text/plain,x" download="x.txt" style="display:block">a download</a>
<div><template shadowrootmode="open"><link rel="dns-prefetch" href="//shadow.skanda-test.invalid"><p>Words in the shadow</p></template></div>
<form action="${url('form')}" method="post"><input name="secret" value="1"><button id="send">Send</button></form>
<iframe src="${url('frame')}"></iframe><iframe srcdoc="<script>parent.parent.postMessage('ran','*')</script>"></iframe>
<object data="${url('object')}"></object><embed src="${url('embed')}"><video src="${url('video')}" autoplay></video>
<svg><script>document.documentElement.dataset.ran = 'svg'</script><image href="${url('svg-image')}"/></svg>
</body></html>`
}

before(async () => {
  if (skip) return
  server = createServer((request, response) => {
    reached.push(request.url)
    response.end('x')
  })
  server.on('connection', () => reached.push('a connection'))
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  port = server.address().port

  sb = makeSandbox()
  folder = join(sb.main, 'app')
  mkdirSync(folder, { recursive: true })
  for (const ending of ['png', 'jpg', 'gif', 'webp', 'avif']) copyFileSync(sample(`small.${ending}`), file(`small.${ending}`))
  writeFileSync(file('drawing.svg'), SVG('<rect width="60" height="80" fill="#c33"/>'))
  writeFileSync(file('paper.pdf'), pdf(['First page', 'Second page with needle', 'Third page', 'Fourth page with needle', 'Fifth page']))
  writeFileSync(file('page.html'), '<!doctype html>\r\n<style>h1 { color: rgb(0, 128, 0) }</style>\r\n<h1>A page</h1><p>caf\u00e9</p>\r\n')
  writeFileSync(file('flow.mmd'), FLOW)
  writeFileSync(file('notes.md'), `# Notes\n\n\`\`\`mermaid\n${FLOW}\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  A --\n\`\`\`\n\n\`\`\`js\nlet a = 1\n\`\`\`\n`)
  writeFileSync(file('plain.txt'), 'only text\n')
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
  for (const c of (await core?.request('state.get'))?.chats ?? []) await core.request('chat.close', { chat: c.id, force: true }).catch(() => {})
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
  server?.closeAllConnections()
  server?.close()
})

async function start(more = {}) {
  ;({ app, page, errors } = await launch(sb, { ...env, ...more }))
  await resize(app, 1440, 900)
}

const pane = (name) => page.locator(`.pane.file[data-file$="/${name}"]`)
const row = (name) => page.locator(`#files .tree button[data-path$="/${name}"]`)
const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name.split('/').pop()))
const focused = () => page.evaluate(() => document.activeElement?.className)
async function open(name) {
  if (!(await page.locator('#files').count())) await page.keyboard.press('Control+Shift+L')
  await row(name).click({ timeout: 10000 })
  await pane(name).waitFor()
}
/** The picture a pane shows, once it is there, with its own width and the one on screen. */
const picture = (name, width) =>
  page.waitForFunction(
    ([n, w]) => {
      const img = document.querySelector(`.pane.file[data-file$="/${n}"] .picture img`)
      return img?.complete && img.naturalWidth && (!w || img.naturalWidth === w) && { width: img.naturalWidth, shown: Math.round(img.getBoundingClientRect().width), src: img.src }
    },
    [name, width],
  ).then((h) => h.jsonValue())
const says = (name, words) => pane(name).getByText(words).first().waitFor()
/** The frame of an HTML file, once it holds the file. */
const frameOf = (words) =>
  waitFor(async () => {
    for (const f of page.frames()) if (f !== page.mainFrame() && (await f.content().catch(() => '')).includes(words)) return f
  }, `a frame with ${words}`)
const pageNumber = (name) => pane(name).getByRole('textbox', { name: 'Page' }).inputValue()
/** Lets everything happen that is about to: two looks at the disk, and any load or refresh. */
const settle = () => page.waitForTimeout(1500)
const noErrors = () => assert.deepEqual(errors.splice(0).filter((e) => !/Content Security Policy|violates|sandboxed|ERR_BLOCKED|blocked/i.test(e)), [])

test('a start, and a text file, load nothing of the viewers', { skip }, async () => {
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => /\$\s*$/m.test(window.__test.screen()))
  await page.keyboard.type('cd app\n')
  chat = (await core.request('state.get')).chats[0].id
  await waitFor(async () => (await core.request('state.get')).chats[0].folder === folder, 'the chat to be in the folder')
  const viewers = async () => (await loaded()).filter((n) => /^(kinds|Viewing|Picture|Pdf|pdf|Html|Diagram|diagrams|documents|Editor)/.test(n))
  assert.deepEqual(await viewers(), [])
  await open('plain.txt')
  await pane('plain.txt').locator('.cm-content').waitFor()
  assert.deepEqual((await viewers()).filter((n) => !/^(documents|Editor)-/.test(n)), [])
})

test('each kind of picture shows, and can be zoomed with the keyboard', { skip }, async () => {
  for (const ending of ['png', 'jpg', 'gif', 'webp', 'avif']) {
    await open(`small.${ending}`)
    assert.equal((await picture(`small.${ending}`)).shown, 60, ending)
  }
  await open('drawing.svg')
  assert.equal((await picture('drawing.svg')).shown, 120)
  assert.deepEqual((await loaded()).filter((n) => /^(Pdf|pdf|Html|Diagram|diagrams)/.test(n)), [], 'only what pictures need')
  await pane('drawing.svg').locator('.viewer').click()
  assert.match(await focused(), /viewer/)
  await page.keyboard.press('+')
  await waitFor(async () => (await picture('drawing.svg')).shown === 150, 'the picture to be larger')
  await page.keyboard.press('0')
  await waitFor(async () => (await picture('drawing.svg')).shown === 120, 'the picture to fit')
  // SVG has its text beside it.
  await pane('drawing.svg').getByRole('button', { name: 'Text' }).click()
  await pane('drawing.svg').locator('.cm-content', { hasText: '<rect' }).waitFor()
  await pane('drawing.svg').getByRole('button', { name: 'Text' }).click()
  await picture('drawing.svg')
  noErrors()
})

test('a PDF shows its pages, with zoom, find and page number', { skip }, async () => {
  await open('paper.pdf')
  const own = pane('paper.pdf')
  await own.locator('.page[data-page-number="1"] .textLayer span', { hasText: 'First page' }).waitFor()
  await own.getByText('of 5').waitFor()
  // Drawn, not only its text: the title is dark on white.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.pdfViewer .page canvas')
    if (!canvas) return false
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
    copy.drawImage(canvas, 0, 0)
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] < 100 && data[i + 3] > 200) dark++
    return dark > 50
  })
  // Only pages near the view are drawn.
  assert.ok((await own.locator('.page canvas').count()) < 5)

  await own.getByRole('textbox', { name: 'Page' }).fill('4')
  await page.keyboard.press('Enter')
  await own.locator('.page[data-page-number="4"] .textLayer span', { hasText: 'Fourth' }).waitFor()
  await waitFor(async () => (await pageNumber('paper.pdf')) === '4', 'page 4')

  await own.locator('.viewer').focus()
  // At once, or the first letters would go to the page on a busy computer.
  assert.equal(await own.locator('.viewer').evaluate((viewer) => {
    viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))
    return document.activeElement.ariaLabel
  }), 'Find in this PDF')
  await page.keyboard.press('Control+f')
  await page.keyboard.type('needle')
  await own.getByText('of 2').waitFor()
  await own.locator('.textLayer .highlight.selected').waitFor()
  const first = await own.locator('.find .count').textContent()
  await page.keyboard.press('Enter')
  await waitFor(async () => (await own.locator('.find .count').textContent()) !== first, 'the next match')
  await page.keyboard.press('Escape')
  await own.locator('.find').waitFor({ state: 'detached' })
  assert.match(await focused(), /viewer/)

  const wide = () => own.locator('.page').first().evaluate((e) => Math.round(e.getBoundingClientRect().width))
  const before = await wide()
  await page.keyboard.press('+')
  await waitFor(async () => (await wide()) > before * 1.2, 'the page to be larger')
  noErrors()
})

test('a web link in a PDF goes to the system browser, and only when it is clicked', { skip }, async () => {
  const own = pane('paper.pdf')
  await own.getByRole('textbox', { name: 'Page' }).fill('1')
  await page.keyboard.press('Enter')
  const link = own.locator('.annotationLayer a')
  await link.waitFor()
  const links = () => app.evaluate(() => globalThis.recorded.links)
  assert.deepEqual(await links(), [])
  await link.click()
  await waitFor(async () => (await links()).length === 1, 'the link')
  assert.deepEqual(await links(), [`http://127.0.0.1:${port}/pdf-link`])
  assert.match(page.url(), /^app:\/\/page\/index\.html/)
  assert.deepEqual(reached, [])
})

test('an HTML file shows, and opens in the browser only from its real place', { skip }, async () => {
  await open('page.html')
  const frame = await frameOf('A page')
  assert.equal(await frame.locator('h1').evaluate((e) => getComputedStyle(e).color), 'rgb(0, 128, 0)')
  assert.equal(await frame.locator('p').textContent(), 'caf\u00e9')
  const files = () => app.evaluate(() => globalThis.recorded.files)
  await pane('page.html').getByRole('button', { name: 'Open in browser' }).click()
  await waitFor(async () => (await files()).length === 1, 'the browser')
  assert.deepEqual(await files(), [file('page.html')])

  // Named as a page, and really a program.
  writeFileSync(file('run.sh'), '<html>\n')
  symlinkSync('run.sh', file('link.html'))
  await open('link.html')
  await pane('link.html').getByRole('button', { name: 'Open in browser' }).click()
  await page.getByText('Only HTML files are opened in the browser.').waitFor()
  const out = await page.evaluate(([r, p]) => window.app.openInBrowser(r, p), [folder, join(sb.home, '.bashrc')])
  assert.equal(out.ok, false)
  assert.equal((await files()).length, 1)
})

test('keys of the app work from inside an HTML file', { skip }, async () => {
  await open('page.html')
  const frame = await frameOf('A page')
  await frame.locator('h1').click()
  await waitFor(async () => /viewer/.test(await focused()), 'the frame to have the keyboard')
  await page.waitForFunction(() => document.querySelector('.pane.file.at'))
  // From the system's side: keys of the test tool go past the place where the main process hears them.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'keyDown', keyCode: 'J', modifiers: ['control', 'shift'] }))
  await waitFor(async () => !/viewer/.test(await focused()), 'the keyboard to be in the next pane')
})

/** Fails when `run` makes the app look up the name of a host: no policy covers that, and the server does not see it. */
async function asksNoName(run) {
  const log = join(sb.dir, 'net.json')
  await app.evaluate(({ session }, log) => session.defaultSession.netLog.startLogging(log), log)
  await run()
  await app.evaluate(({ session }) => session.defaultSession.netLog.stopLogging())
  assert.deepEqual(readFileSync(log, 'utf8').match(/\w+\.skanda-test\.invalid/g), null)
}
/** Opens the hostile page, presses everything in it, and looks at what it got. */
async function tryHostile() {
  await open('hostile.html')
  const frame = await frameOf('Words of the page')
  await settle()
  for (const id of ['out', 'top', 'new', 'script', 'down', 'send']) {
    await frame.locator(`#${id}`).click({ timeout: 3000 })
    await frame.locator(`#${id}`).click({ timeout: 3000, button: 'middle' })
    await frame.locator(`#${id}`).click({ timeout: 3000, modifiers: ['Control'] })
  }
  await settle()
  const seen = await frame.evaluate(() => ({
    ran: document.documentElement.dataset.ran ?? null,
    address: location.href.split('/').slice(0, 3).join('/'),
    origin: self.origin,
    color: getComputedStyle(document.querySelector('p')).color,
    inline: document.querySelector('#inline').naturalWidth,
    remote: document.querySelector('img').naturalWidth,
  }))
  assert.deepEqual(seen, { ran: null, address: 'app://shown', origin: 'null', color: 'rgb(9, 99, 9)', inline: 60, remote: 0 })
  assert.equal(await page.evaluate(() => window.ran), 0, 'nothing was sent to the page')
  assert.match(page.url(), /^app:\/\/page\/index\.html/)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  assert.deepEqual(reached, [])
}
const listen = () => page.evaluate(() => {
  window.ran = 0
  window.addEventListener('message', (e) => e.data === 'ran' && window.ran++)
})

test('a hostile HTML file runs nothing, goes nowhere and reaches no network', { skip }, async () => {
  writeFileSync(file('hostile.html'), hostile())
  // Also what no policy covers leads nowhere: the session of the app has no way to the network.
  const answer = await app.evaluate(({ net }, p) => net.fetch(`http://127.0.0.1:${p}/control`).then(String, (e) => e.message), port)
  assert.match(answer, /ERR_PROXY_CONNECTION_FAILED/)
  await listen()
  await asksNoName(tryHostile)
})

test('a frame in the page gets no permission, also not the one for fonts', { skip }, async () => {
  const frame = await frameOf('Words of the page')
  const state = await frame.evaluate(() => navigator.permissions.query({ name: 'local-fonts' }).then((s) => s.state, (e) => e.name))
  assert.notEqual(state, 'granted')
  assert.equal(await page.evaluate(() => navigator.permissions.query({ name: 'local-fonts' }).then((s) => s.state)), 'granted')
})

test('a hostile SVG runs nothing and loads nothing', { skip }, async () => {
  const url = (name) => `http://127.0.0.1:${port}/${name}`
  writeFileSync(
    file('hostile.svg'),
    SVG(
      `<script>parent.postMessage('ran', '*'); fetch('${url('svg-fetch')}')</script><script href="${url('svg-script')}"/>
      <style>@import url(${url('svg-import')}); rect { fill: url(${url('svg-fill')}#a) }</style>
      <image href="${url('svg-image')}" width="9" height="9"/><use href="${url('svg-use')}#a"/>
      <foreignObject width="50" height="50"><link xmlns="http://www.w3.org/1999/xhtml" rel="dns-prefetch" href="//svg.skanda-test.invalid"/><iframe xmlns="http://www.w3.org/1999/xhtml" src="${url('svg-frame')}"/></foreignObject>
      <a href="${url('svg-link')}"><rect width="120" height="80" onclick="parent.postMessage('ran', '*')"/></a>`,
      ` onload="parent.postMessage('ran', '*')"`,
    ),
  )
  await asksNoName(async () => {
    await open('hostile.svg')
    await picture('hostile.svg', 120)
    await settle()
  })
  await pane('hostile.svg').locator('.picture img').click()
  await settle()
  assert.equal(await page.evaluate(() => window.ran), 0)
  assert.equal(await pane('hostile.svg').locator('svg rect, svg script').count(), 0, 'it is only a picture')
  assert.deepEqual(reached, [])
})

test('a Mermaid file and a block in Markdown are drawn, also in the dark, and an error shows its text', { skip }, async () => {
  await open('flow.mmd')
  const light = await picture('flow.mmd')
  assert.ok(light.width > 200, `${light.width}`)
  assert.match(light.src, /^blob:/)
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = nativeTheme.shouldUseDarkColors ? 'light' : 'dark'))
  await waitFor(async () => (await picture('flow.mmd')).src !== light.src, 'the other drawing')

  await open('notes.md')
  const own = pane('notes.md')
  await own.getByRole('button', { name: 'Formatted' }).click()
  await page.waitForFunction(() => document.querySelector('.diagram img')?.naturalWidth > 200)
  assert.equal(await own.locator('.diagram img').count(), 1)
  await own.locator('.diagram .why', { hasText: 'This diagram cannot be drawn.' }).waitFor()
  assert.match(await own.locator('.diagram pre').textContent(), /A --/)
  assert.match(await own.locator('pre', { hasText: 'let a = 1' }).textContent(), /let a = 1/)
  noErrors()
})

test('a hostile diagram runs nothing and loads nothing', { skip }, async () => {
  const url = (name) => `http://127.0.0.1:${port}/${name}`
  writeFileSync(
    file('hostile.mmd'),
    `%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "@import url(${url('theme')}); * { background: url(${url('css')}) }", "fontFamily": "x; } @import url(${url('font')})"}}%%
flowchart LR
  A["<img src='${url('image')}' onerror='parent.postMessage(1)'><script>postMessage('ran')</script>words"] --> B@{ img: "${url('node')}", label: "b", w: 60, h: 60 }
  click A "${url('click')}"
  click A call alert(1)
`,
  )
  await open('hostile.mmd')
  await pane('hostile.mmd').locator('.picture img, .why').first().waitFor()
  await settle()
  assert.equal(await page.evaluate(() => window.ran), 0)
  assert.deepEqual(reached, [])
  assert.equal(await pane('hostile.mmd').locator('foreignObject, script, iframe').count(), 0)
})

test('a broken file of each kind gives a message', { skip }, async () => {
  const junk = Buffer.from([0, 1, 2, 3, 255, 254, 0, 9])
  const cut = (name, bytes) => readFileSync(sample(name)).subarray(0, bytes)
  const broken = {
    'junk.png': junk,
    'empty.png': Buffer.alloc(0),
    'cut.png': cut('small.png', 20),
    'cut.jpg': cut('small.jpg', 30),
    'cut.gif': cut('small.gif', 12),
    'cut.webp': cut('small.webp', 24),
    'cut.avif': cut('small.avif', 60),
    'cut.pdf': Buffer.from('%PDF-1.7\nnothing more'),
    'junk.pdf': junk,
    'broken.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect'),
  }
  for (const [name, bytes] of Object.entries(broken)) {
    writeFileSync(file(name), bytes)
    await open(name)
    await says(name, /cannot be shown\. It may be broken/)
  }
  writeFileSync(file('empty.html'), '')
  await open('empty.html')
  await says('empty.html', 'This file is empty.')
  writeFileSync(file('broken.mmd'), 'flowchart LR\n  A --')
  await open('broken.mmd')
  await says('broken.mmd', /This diagram cannot be drawn\./)
  // Broken files that are text have their text.
  await pane('broken.mmd').getByRole('button', { name: 'Text' }).click()
  await pane('broken.mmd').locator('.cm-content', { hasText: 'A --' }).waitFor()
})

test('a picture that is or claims to be too large is not decoded', { skip }, async () => {
  const huge = Buffer.from(readFileSync(sample('small.png')))
  huge.writeUInt32BE(60000, 16)
  huge.writeUInt32BE(60000, 20)
  writeFileSync(file('huge.png'), huge)
  await open('huge.png')
  await says('huge.png', /too large to be shown: 60000 × 60000/)
  writeFileSync(file('heavy.png'), Buffer.concat([readFileSync(sample('small.png')), Buffer.alloc(32 << 20)]))
  await open('heavy.png')
  await says('heavy.png', 'Pictures above 32 MiB are not opened.')
})

test('a wrong ending does not matter', { skip }, async () => {
  copyFileSync(sample('small.png'), file('picture.txt'))
  await open('picture.txt')
  await picture('picture.txt', 60)
  copyFileSync(sample('small.jpg'), file('photo.pdf'))
  await open('photo.pdf')
  await picture('photo.pdf', 60)
  copyFileSync(file('paper.pdf'), file('paper.png'))
  await open('paper.png')
  await pane('paper.png').locator('.textLayer span', { hasText: 'First page' }).waitFor()
  copyFileSync(file('drawing.svg'), file('drawing.html'))
  await open('drawing.html')
  await picture('drawing.html', 120)
  copyFileSync(file('page.html'), file('page.svg'))
  await open('page.svg')
  await pane('page.svg').locator('iframe').waitFor()
  writeFileSync(file('starts.md'), '<svg></svg>\n\nWords after it\n')
  await open('starts.md')
  await pane('starts.md').locator('.cm-content', { hasText: 'Words after it' }).waitFor()
  writeFileSync(file('words.png'), 'only words\n')
  await open('words.png')
  await pane('words.png').locator('.cm-content', { hasText: 'only words' }).waitFor()
})

test('a file that changes on disk is shown again, at the same page and zoom', { skip }, async () => {
  await open('small.png')
  await picture('small.png', 60)
  await pane('small.png').locator('.viewer').focus()
  for (const key of ['1', '+']) await page.keyboard.press(key)
  await waitFor(async () => (await picture('small.png')).shown === 75, 'the zoom')
  // A picture of another size, put in place as editors do.
  const wider = await page.evaluate(async () => {
    const blob = await new OffscreenCanvas(100, 50).getContext('2d').canvas.convertToBlob()
    return [...new Uint8Array(await blob.arrayBuffer())]
  }).catch(() => null)
  assert.ok(wider, 'a picture made by the page')
  writeFileSync(file('next.png'), Buffer.from(wider))
  renameSync(file('next.png'), file('small.png'))
  assert.equal((await picture('small.png', 100)).shown, 125)

  // Broken for a while, as when a program is still writing it.
  writeFileSync(file('small.png'), Buffer.from([0, 1, 2]))
  await says('small.png', /It may be broken/)
  copyFileSync(sample('small.png'), file('small.png'))
  assert.equal((await picture('small.png', 60)).shown, 75)

  await open('paper.pdf')
  const own = pane('paper.pdf')
  await own.getByRole('textbox', { name: 'Page' }).fill('3')
  await page.keyboard.press('Enter')
  await own.locator('.page[data-page-number="3"] .textLayer span', { hasText: 'Third' }).waitFor()
  await own.locator('.viewer').focus()
  await page.keyboard.press('-')
  const zoom = await own.locator('.bar [aria-live]').textContent()
  await waitFor(async () => (await pageNumber('paper.pdf')) === '3', 'page 3')
  await settle()
  writeFileSync(file('paper.pdf'), pdf(['One', 'Two', 'Three is new', 'Four', 'Five', 'Six']))
  await own.locator('.page[data-page-number="3"] .textLayer span', { hasText: 'Three is new' }).waitFor()
  await own.getByText('of 6').waitFor()
  assert.equal(await pageNumber('paper.pdf'), '3')
  assert.equal(await own.locator('.bar [aria-live]').textContent(), zoom)

  await open('page.html')
  await frameOf('A page')
  writeFileSync(file('page.html'), '<h1>Another page</h1>')
  await frameOf('Another page')
  await open('flow.mmd')
  const old = await picture('flow.mmd')
  writeFileSync(file('flow.mmd'), `${FLOW}  C --> D[Done] --> E[And more] --> F[And the end]\n`)
  await waitFor(async () => (await picture('flow.mmd')).width > old.width, 'the longer diagram')
  await open('drawing.svg')
  await picture('drawing.svg', 120)
  writeFileSync(file('drawing.svg'), SVG('<rect width="60" height="80"/>').replace('width="120"', 'width="200"'))
  await picture('drawing.svg', 200)
})

test('a PDF of 24 MiB comes in pieces while a terminal keeps printing', { skip }, async () => {
  writeFileSync(file('large.pdf'), pdf(['A large one', 'Its end'], 24 << 20))
  core.input(chat, 'for i in $(seq 1 100000); do echo "tick $i"; sleep 0.01; done\r')
  await onScreen(page, 'tick 5')
  // The longest time between two changes of the terminal while the file is on its way.
  await page.evaluate(() => {
    const tick = () => Number([...window.__test.screen().matchAll(/tick (\d+)/g)].at(-1)?.[1] ?? 0)
    const watch = { last: tick(), at: performance.now(), gap: 0, ticks: 0 }
    window.watching = watch
    watch.timer = setInterval(() => {
      const now = tick()
      if (now === watch.last) return
      watch.gap = Math.max(watch.gap, performance.now() - watch.at)
      Object.assign(watch, { ticks: watch.ticks + now - watch.last, last: now, at: performance.now() })
    }, 5)
  })
  await row('large.pdf').click({ timeout: 10000 })
  await pane('large.pdf').locator('.textLayer span', { hasText: 'A large one' }).waitFor({ timeout: 30000 })
  const { gap, ticks } = await page.evaluate(() => (clearInterval(window.watching.timer), window.watching))
  assert.ok(ticks > 5, `${ticks} lines were printed meanwhile`)
  assert.ok(gap < 1000, `the terminal stood still for ${Math.round(gap)} ms`)
  core.input(chat, '\x03')
})

test('the pane lets go of a file when it closes', { skip }, async () => {
  const { files } = await page.evaluate(() => ({ files: Object.keys(window.__test.view().files).length }))
  assert.ok(files >= 1)
  await pane('large.pdf').getByRole('button', { name: 'Close large.pdf' }).click()
  await pane('large.pdf').waitFor({ state: 'detached' })
  await page.waitForFunction(() => !Object.keys(window.__test.view().files).some((p) => p.endsWith('large.pdf')))
})

test('the policies hold by themselves, with the network left on', { skip }, async () => {
  await app.close()
  await start({ WINDOW_TEST_NET: '1' })
  await page.locator('.xterm').first().waitFor()
  await listen()
  // The network is there: the system's own requests from the main process would pass.
  const answer = await app.evaluate(({ net }, p) => net.fetch(`http://127.0.0.1:${p}/control`).then((r) => r.status), port)
  assert.equal(answer, 200)
  assert.ok(reached.splice(0).includes('/control'))
  writeFileSync(file('hostile.html'), hostile())
  await asksNoName(tryHostile)
  await asksNoName(async () => {
    await open('hostile.svg')
    await picture('hostile.svg', 120)
    await settle()
  })
  await settle()
  assert.deepEqual(reached, [])
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  assert.equal(
    policy,
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; frame-src app://shown; base-uri 'none'; form-action 'none'",
  )
})
