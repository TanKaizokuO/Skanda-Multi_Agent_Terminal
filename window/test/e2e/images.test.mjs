/**
 * Pictures in the terminal: the built app with the real core and real shells. The pictures are made here, each of one
 * colour, and found again by counting its dots on the layer they are drawn on. `SHOTS=<folder>` keeps screenshots.
 * Steps run in order on one window.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { appEnv, cleanUp, coreClient, launch, makeSandbox, realCore, resize, startDisplay, waitFor } from './harness.mjs'

const skip = !existsSync(realCore) && 'core/target/release/core is not built'
const shell = ['/usr/bin/zsh', '/bin/zsh', '/bin/bash'].find((s) => existsSync(s))

/** Sixel of one colour, in percent. Newlines mean nothing to it. */
function sixel(width, height, [r, g, b], { newlines = false, atLeast = 0 } = {}) {
  const end = newlines ? '\n' : ''
  const band = `#1!${width}~`
  let out = `\x1bPq"1;1;${width};${height}#1;2;${r};${g};${b}`
  // A band drawn over itself makes the data longer and leaves the picture as it was.
  const times = Math.ceil(atLeast / ((height / 6) * (band.length + 1))) || 1
  for (let y = 0; y < height; y += 6) out += `${`${band}$${end}`.repeat(times)}-${end}`
  return `${out}\x1b\\`
}

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
/** A PNG of one colour, or of noise that cannot be made small. */
function png(width, height, [r, g, b], noise = false) {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2], 8)
  const rows = Buffer.alloc(height * (1 + width * 3))
  let seed = 1
  for (let y = 0, at = 0; y < height; y++) {
    at++
    for (let x = 0; x < width; x++, at += 3) {
      if (noise) for (let i = 0; i < 3; i++) rows[at + i] = (seed = (seed * 48271) % 2147483647) >> 16
      else rows.set([r, g, b], at)
    }
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([signature, chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
/** The iTerm2 protocol. `wrapped` breaks the data into lines, as `base64` does by itself. */
function iterm(file, { args = '', wrapped = false } = {}) {
  const data = file.toString('base64')
  return `\x1b]1337;File=inline=1;size=${file.length}${args}:${wrapped ? data.replace(/.{76}/g, '$&\n') : data}\x07`
}

const RED = '255,0,0'
const GREEN = '0,255,0'
const BLUE = '0,0,255'

let sb, display, env, app, page, errors, core, first, second

before(async () => {
  if (skip) return
  sb = makeSandbox()
  display = await startDisplay(sb)
  env = appEnv(sb, display, { core: realCore, shell })
  ;({ app, page, errors } = await launch(sb, env))
  await resize(app, 1440, 900)
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await page.reload()
  await page.getByRole('heading', { name: 'No open chats' }).waitFor()
})

after(async () => {
  if (skip) return
  core?.close()
  await app?.close().catch(() => {})
  await cleanUp(sb)
  display?.stop()
})

const current = () => page.evaluate(() => window.__test.view().current)
const at = (id) => page.waitForFunction((i) => window.__test.view().current === i, id)
const prompt = (chat) => page.waitForFunction((c) => /[%$#]\s*$/.test(window.__test.screen(c).trimEnd()), chat)
const opens = async (key) => {
  const old = await current()
  await page.keyboard.press(key)
  await page.waitForFunction((o) => ![o, null].includes(window.__test.view().current), old)
  const id = await current()
  await prompt(id)
  return id
}
const go = async (chat) => {
  await page.locator(`#topline .tab[data-chat="${chat}"] .open`).click()
  await at(chat)
}
let mark = 0
/** Runs a command in the chat with the keyboard and waits until the shell has printed a line after it. */
async function run(command, timeout = 8000) {
  const word = `ran-${++mark}`
  await page.keyboard.type(`${command}; echo ${word}`)
  await page.keyboard.press('Enter')
  await page.waitForFunction((w) => window.__test.screen().includes(`\n${w}`) || window.__test.screen().startsWith(w), word, { timeout })
}
/**
 * Writes a file into the main folder and has the shell print it, with a newline after it as programs that draw
 * pictures print one: else the next line would cover the bottom row of the picture.
 */
async function show(name, data, timeout) {
  writeFileSync(join(sb.main, name), `${data}\n`)
  await run(`cat ~/Code/projects/${name}`, timeout)
}
/** All lines of a terminal, its history too. */
const lines = (chat) =>
  page.evaluate((c) => {
    const buffer = window.__test.terminal(c).buffer.active
    return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true))
  }, chat)
/** Data of a picture printed as text has long runs of one of these. */
const noGarbage = async (chat) => assert.deepEqual((await lines(chat)).filter((l) => /~{4}|#1|!\d{3}|[A-Za-z0-9+/]{60}|1337|999/.test(l)), [])
/** How many dots of each colour the pictures of a terminal on screen have. */
const dots = (chat) =>
  page.evaluate((c) => {
    const layer = window.__test.terminal(c)?.element.querySelector('canvas.xterm-image-layer')
    const found = {}
    if (!layer) return found
    // Read from a copy: the layer itself is not made for reading.
    const copy = new OffscreenCanvas(layer.width, layer.height).getContext('2d', { willReadFrequently: true })
    copy.drawImage(layer, 0, 0)
    const { data } = copy.getImageData(0, 0, layer.width, layer.height)
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}`
      found[key] = (found[key] ?? 0) + 1
    }
    return found
  }, chat)
const has = (chat, colours) =>
  waitFor(async () => {
    const found = await dots(chat)
    return Object.entries(colours).every(([colour, n]) => Math.abs((found[colour] ?? 0) - n) <= n * 0.02) && Object.keys(found).length === Object.keys(colours).length
  }, `${JSON.stringify(colours)} in chat ${chat}`).catch(async (e) => { throw new Error(`${e.message}: found ${JSON.stringify(await dots(chat))}`) })
const memory = (chat) => page.evaluate((c) => window.__test.pictures(c), chat)
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) })

const red = () => sixel(240, 96, [100, 0, 0])
const green = () => iterm(png(200, 100, [0, 255, 0]))

test('a Sixel and an iTerm2 picture show, under a page that still forbids eval', { skip }, async () => {
  first = await opens('Enter')
  await show('red.six', red())
  await has(first, { [RED]: 240 * 96 })
  await shot('sixel')
  await run('clear')
  await show('green.iterm', green())
  await has(first, { [GREEN]: 200 * 100 })
  await shot('iterm2')
  await run('clear')
  await show('red.six', red())
  await show('green.iterm', green())
  await has(first, { [RED]: 240 * 96, [GREEN]: 200 * 100 })
  await shot('both')
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval';/)
  assert.ok(!policy.includes("'unsafe-eval'"))
})

test('a program that asks is told that the terminal draws Sixel, and how large a cell is', { skip }, async () => {
  // What a program does: ask, and read the answers from the terminal.
  writeFileSync(
    join(sb.main, 'ask.mjs'),
    `import { writeFileSync } from 'node:fs'
let got = ''
process.stdin.setRawMode(true)
process.stdin.on('data', (d) => {
  got += d
  if (got.includes('t')) (writeFileSync('answers', got), process.exit())
})
process.stdout.write('\\x1b[c\\x1b[?1;1;0S\\x1b[16t')
`,
  )
  await run(`(cd ~/Code/projects && ${process.execPath} ask.mjs)`)
  const answers = readFileSync(join(sb.main, 'answers'), 'utf8')
  assert.match(answers, /^\x1b\[\?62;4;9;22c/, '4 is Sixel')
  assert.match(answers, /\x1b\[\?1;0;256S/)
  const [, height, width] = answers.match(/\x1b\[6;(\d+);(\d+)t/)
  assert.ok(height > 10 && width > 4, `a cell of ${width} by ${height}`)
})

test('a picture of over 1 MiB shows, and the text after it is whole', { skip }, async () => {
  await run('clear')
  const big = sixel(240, 96, [0, 0, 100], { atLeast: 1 << 20 })
  assert.ok(big.length > 1 << 20)
  await show('big.six', big)
  await has(first, { [BLUE]: 240 * 96 })
  await noGarbage(first)
  await run('clear')
  const noise = png(700, 500, [0, 0, 0], true)
  assert.ok(noise.length > 1 << 20)
  await show('big.iterm', iterm(noise))
  await waitFor(async () => Object.values(await dots(first)).reduce((a, b) => a + b, 0) > 100_000, 'the large picture')
  await noGarbage(first)
  await prompt(first)
})

test('switching chats keeps each one its own pictures, also in a terminal used again', { skip }, async () => {
  await run('clear')
  await show('red.six', red())
  await has(first, { [RED]: 240 * 96 })

  second = await opens('Control+Shift+D')
  assert.deepEqual(await dots(second), {})
  await show('green.iterm', green())
  await has(second, { [GREEN]: 200 * 100 })
  await go(first)
  await has(first, { [RED]: 240 * 96 })
  await go(second)
  // Printed while its terminal is not on screen.
  writeFileSync(join(sb.main, 'blue.six'), `${sixel(240, 96, [0, 0, 100])}\n`)
  core.input(first, 'cat ~/Code/projects/blue.six\r')
  await go(first)
  await has(first, { [RED]: 240 * 96, [BLUE]: 240 * 96 })
  await go(second)
  await has(second, { [GREEN]: 200 * 100 })

  // More chats than stay alive: the terminal of the first is wiped and given to another.
  const plain = []
  for (let i = 0; i < 4; i++) {
    plain.push(await opens('Control+Shift+D'))
    await run('echo no picture here')
    assert.deepEqual(await dots(plain[i]), {}, 'nothing of another chat shows')
    assert.equal(await memory(plain[i]), 0, 'and nothing of it is kept')
  }
  assert.ok(!(await page.evaluate(() => window.__test.report().alive)).includes(first))

  // Back again: the core replays the output, and the pictures with it.
  await go(first)
  await has(first, { [RED]: 240 * 96, [BLUE]: 240 * 96 })
  await noGarbage(first)
  await go(second)
  await has(second, { [GREEN]: 200 * 100 })
})

test('two panes show their own pictures', { skip }, async () => {
  await go(first)
  await run('clear')
  await show('red.six', red())
  await has(first, { [RED]: 240 * 96 })
  await page.keyboard.press('Control+Shift+E')
  await page.waitForFunction(() => window.__test.report().onScreen.length === 2)
  const beside = await current()
  await prompt(beside)
  await show('green.iterm', green())
  await has(beside, { [GREEN]: 200 * 100 })
  await has(first, { [RED]: 240 * 96 })
  await shot('two-panes')
  await core.request('chat.close', { chat: beside })
  await page.waitForFunction(() => window.__test.report().onScreen.length === 1)
})

test('over a limit a picture is left out and the text goes on', { skip }, async () => {
  await go(first)
  await run('clear')
  /** Prints it and says what is then kept and drawn. */
  const left = async (name, data) => {
    await show(name, data, 20_000)
    await noGarbage(first)
    return { memory: await memory(first), dots: Object.keys(await dots(first)).length }
  }
  await run('clear; printf "\\ec"')
  const nothing = { memory: 0, dots: 0 }
  // More dots than one picture may have.
  assert.deepEqual(await left('wide.six', sixel(4000, 2100, [100, 0, 0])), nothing)
  // The same by scaling a small file up, which the addon would allow.
  assert.deepEqual(await left('scaled.iterm', iterm(png(10, 10, [0, 255, 0]), { args: ';width=4000px;height=2100px;preserveAspectRatio=0' })), nothing)
  // A file of more dots than are read at all.
  assert.deepEqual(await left('huge.iterm', iterm(png(4200, 4200, [0, 255, 0]))), nothing)
  // Rows of uneven length: 40 kB that would take gigabytes.
  assert.deepEqual(await left('tall.six', `\x1bPq#1!16000~-${'~-'.repeat(20_000)}\x1b\\`), nothing)
  // Rows with nothing in them would scroll for a long time.
  assert.deepEqual(await left('empty.six', `\x1bPq${'-'.repeat(1_000_000)}\x1b\\`), nothing)
  // More data than one picture may have.
  assert.deepEqual(await left('long.six', sixel(240, 96, [100, 0, 0], { atLeast: 4_100_000 })), nothing)
  assert.deepEqual(await left('long.iterm', iterm(Buffer.alloc(3_000_001))), nothing)
  // A file that is not what it says.
  const broken = png(20, 20, [1, 2, 3])
  broken.fill(7, 41, 60)
  assert.deepEqual(await left('broken.iterm', iterm(broken)), nothing)
  // Just within the limit on data, both kinds show, every time.
  await show('full.six', sixel(240, 96, [100, 0, 0], { atLeast: 3_900_000 }), 20_000)
  await has(first, { [RED]: 240 * 96 })
  await run('clear; printf "\\ec"')
  const full = png(990, 990, [0, 0, 0], true)
  assert.ok(full.length > 2_900_000 && full.length <= 3_000_000)
  await show('full.iterm', iterm(full), 20_000)
  await waitFor(async () => (await memory(first)) > 1, 'the picture just within the limit')
})

test('many large pictures at once neither fill the memory nor hold up the window', { skip }, async () => {
  const busy = await opens('Control+Shift+D')
  // 30 bytes each, and each asks for 7.8 million dots.
  const one = '\x1bPq"1;1;2800;2800#1;2;100;0;0~\x1b\\'
  writeFileSync(join(sb.main, 'bomb.six'), one.repeat(300))
  // The longest time in which the window drew nothing.
  await page.evaluate(() => {
    window.__longest = 0
    let last = performance.now()
    const tick = (now) => {
      window.__longest = Math.max(window.__longest, now - last)
      last = now
      if (!window.__stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await run('cat ~/Code/projects/bomb.six', 60_000)
  const longest = await page.evaluate(() => ((window.__stop = true), window.__longest))
  assert.ok(longest < 500, `the window stood still for ${longest} ms`)
  assert.ok((await memory(busy)) <= 32.1, `${await memory(busy)} MB are kept`)
  // 50 pictures of a million dots each: the oldest make room.
  await run('clear')
  await show('many.six', `${sixel(1000, 1002, [0, 100, 0])}\n`.repeat(50), 60_000)
  const kept = await memory(busy)
  assert.ok(kept > 20 && kept <= 32.1, `${kept} MB are kept`)
  await run('clear; printf "\\ec"')
  assert.equal(await memory(busy), 0)
  // Closed while pictures of both kinds are still being made.
  writeFileSync(join(sb.main, 'small.iterm'), `${green()}\n`.repeat(200))
  core.input(busy, 'cd ~/Code/projects; cat small.iterm bomb.six\r')
  await page.waitForTimeout(100)
  await core.request('chat.close', { chat: busy, force: true })
  await page.locator(`#topline .tab[data-chat="${busy}"]`).waitFor({ state: 'detached' })
  await go(first)
})

test('the next window has the pictures again, and old output asks the terminal nothing', { skip }, async () => {
  await run('clear')
  await show('red.six', red())
  await run(`(cd ~/Code/projects && ${process.execPath} ask.mjs)`)
  await show('green.iterm', green())
  await prompt(first)
  await app.close()
  const again = await launch(sb, env)
  ;({ app, page } = again)
  errors.push(...again.errors)
  await resize(app, 1440, 900)
  await at(first)
  await has(first, { [RED]: 240 * 96, [GREEN]: 200 * 100 })
  // An answer typed again would stand at the prompt.
  await page.waitForTimeout(500)
  assert.match((await page.evaluate(() => window.__test.screen())).trimEnd(), /% $|[%$#]$/)
  await run('echo untouched')
  assert.ok((await lines(first)).includes('untouched'))
})

test('a replay waits for a Sixel decoder that is slow to start', { skip }, async () => {
  await go(first)
  await run('clear')
  await show('red.six', red())
  await has(first, { [RED]: 240 * 96 })
  await page.context().addInitScript(() => {
    const make = WebAssembly.instantiate
    WebAssembly.instantiate = (...args) => new Promise((done) => setTimeout(() => done(make(...args)), 300))
  })
  await page.reload()
  await at(first)
  await has(first, { [RED]: 240 * 96 })
})

test('a replay that begins inside a picture prints nothing of it', { skip }, async () => {
  await go(second)
  // Text that stays on one line, so that anything printed of the picture would still be there to see.
  writeFileSync(join(sb.main, 'filler.mjs'), "process.stdout.write('.........\\r'.repeat(Number(process.argv[2]) / 10))\n")
  const pictures = {
    // Both with newlines, which is where a replay would otherwise begin.
    'cut.six': sixel(240, 96, [100, 0, 0], { newlines: true, atLeast: 1 << 20 }),
    'cut.iterm': iterm(png(700, 500, [0, 0, 0], true), { wrapped: true }),
  }
  for (const [name, data] of Object.entries(pictures)) {
    await run('clear; printf "\\ec"')
    // The core keeps the last 4 MiB: half a megabyte less of text leaves the end of the picture in it.
    writeFileSync(join(sb.main, name), `${data}\n`)
    await run(`cat ~/Code/projects/${name}; ${process.execPath} ~/Code/projects/filler.mjs ${(4 << 20) - (1 << 19)}`, 20_000)
    await app.close()
    const again = await launch(sb, env)
    ;({ app, page } = again)
    errors.push(...again.errors)
    await resize(app, 1440, 900)
    await at(second)
    await page.waitForFunction((w) => window.__test.screen().includes(w), `ran-${mark}`)
    await noGarbage(second)
    assert.deepEqual(await dots(second), {}, 'a picture that is not whole is not shown')
    await run('echo after-the-cut')
  }
})

test('nothing was written to the console as an error', { skip }, async () => {
  // The addon says when it drops a picture for its size.
  assert.deepEqual(errors.filter((l) => !/^warning: (SIXEL: |IIP: |task queue exceeded)/.test(l)), [])
})
