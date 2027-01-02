/**
 * Measures the production build (run `pnpm build` first) in a headless sway on
 * the real graphics card at 60 Hz. Prints one JSON object. Uses only temporary folders.
 */
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appEnv, cleanUp, coreClient, electronPath, launch, makeSandbox, realCore, resize, root, startDisplay, waitFor } from './e2e/harness.mjs'

const shell = '/usr/bin/zsh'
const stats = (list) => {
  const s = [...list].sort((a, b) => a - b)
  const at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10
  return { n: s.length, median: at(0.5), p99: at(0.99), max: at(1) }
}

function memory(pid) {
  const parents = new Map()
  for (const name of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
    } catch {}
  }
  const mine = [pid]
  for (let i = 0; i < mine.length; i++) for (const [child, parent] of parents) if (parent === mine[i]) mine.push(child)
  let pss = 0
  for (const p of mine) {
    try {
      pss += Number(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1])
    } catch {}
  }
  return Math.round(pss / 1024)
}

const result = {}
const sb = makeSandbox()
const display = await startDisplay(sb)
const env = appEnv(sb, display, { core: realCore, shell })
let app, page, core

/** Types into the terminal with the keyboard: from each key event to the frame in which xterm drew its echo. */
async function typing(count) {
  await page.evaluate(() => {
    window.__keys = []
    const term = window.__test.terminal()
    let t = null
    let x = 0
    const down = (e) => {
      if (e.key !== 'a') return
      t = e.timeStamp
      x = term.buffer.active.cursorX
    }
    window.addEventListener('keydown', down, true)
    const drawn = term.onRender(() => {
      if (t === null || term.buffer.active.cursorX === x) return
      window.__keys.push(performance.now() - t)
      t = null
    })
    window.__typed = () => {
      window.removeEventListener('keydown', down, true)
      drawn.dispose()
      return window.__keys
    }
  })
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('a')
    await page.waitForFunction((n) => window.__keys.length > n, i)
    // Keys land at every point of the frame, as typing does.
    await page.waitForTimeout(3 + ((i * 7) % 17))
    if (i % 40 === 39) await page.keyboard.press('Control+U')
  }
  const keys = await page.evaluate(() => window.__typed())
  return { ...stats(keys), over20ms: keys.filter((k) => k > 20).length, p95: Math.round([...keys].sort((a, b) => a - b)[Math.floor(count * 0.95)] * 10) / 10 }
}

const promptShown = () => page.evaluate(() => new Promise((done) => {
  const look = () => (/[%$#]\s*$/m.test(window.__test?.screen() ?? '') ? done(Date.now()) : requestAnimationFrame(look))
  look()
}))

try {
  ;({ app, page } = await launch(sb, env))
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await core.request('chat.create', { cols: 100, rows: 30 })
  await app.close()

  // 1. Launch to typing-ready: core running, one chat, automation attached.
  const launches = []
  for (let i = 0; i < 5; i++) {
    const start = Date.now()
    ;({ app, page } = await launch(sb, env))
    launches.push((await promptShown()) - start)
    await app.close()
  }
  result.launchToPromptMs = stats(launches)

  ;({ app, page } = await launch(sb, env))
  await resize(app, 1440, 900)
  await promptShown()
  result.gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'none'
  })
  result.webgl = await page.evaluate(() => window.__test.report().webgl)

  // 2. Key to screen: from the key event to the frame in which xterm drew the echo.
  result.keyToDrawnMs = await typing(200)
  await page.keyboard.press('Control+U')

  // 3. Chat switch: from the shortcut to the frame after the other terminal is on screen.
  for (let i = 1; i <= 5; i++) {
    if (i > 1) {
      const before = await page.evaluate(() => window.__test.view().current)
      await page.keyboard.press('Control+Shift+N')
      await page.waitForFunction((b) => window.__test.view().current !== b, before)
      await promptShown()
    }
    await page.keyboard.type(`echo chat-number-${i}\n`)
    await page.waitForFunction((n) => window.__test.screen().includes(`\nchat-number-${n}`), i)
  }
  await page.waitForTimeout(1500)
  result.memoryMB5Chats = { window: memory(app.process().pid) }
  result.memoryMB5Chats.core = Math.round(
    readdirSync('/proc').filter((n) => /^\d+$/.test(n)).reduce((sum, n) => {
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes(sb.socket)) return sum
        return sum + Number(readFileSync(`/proc/${n}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]) / 1024
      } catch {
        return sum
      }
    }, 0),
  )

  const switches = async (times) => {
    await page.evaluate(() => {
      window.__switch = []
      window.__from = (e) => {
        if (e.key !== 'Tab' || !e.ctrlKey) return
        const t = e.timeStamp
        // The app's own handler has already run, so the old terminal is the one remembered.
        const before = window.__prev
        const look = () => {
          const term = window.__test.terminal()
          // The other terminal with its text on it, then one more frame for it to be shown.
          if (term && term !== before && window.__test.screen().includes('chat-number-'))
            requestAnimationFrame(() => ((window.__prev = term), window.__switch.push(performance.now() - t)))
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }
      window.__prev = window.__test.terminal()
      window.addEventListener('keydown', window.__from, true)
    })
    for (let i = 0; i < times.length; i++) {
      await page.keyboard.press(times[i])
      await page.waitForFunction((n) => window.__switch.length > n, i)
      await page.waitForTimeout(30)
    }
    const measured = await page.evaluate(() => {
      window.removeEventListener('keydown', window.__from, true)
      return window.__switch
    })
    return stats(measured)
  }
  // Back and forth between two chats that are alive.
  result.switchAliveMs = await switches(Array.from({ length: 40 }, (_, i) => (i % 2 ? 'Control+Tab' : 'Control+Shift+Tab')))
  // Round all five with four alive: every step is a replay from the core.
  result.switchReplayMs = await switches(Array.from({ length: 20 }, () => 'Control+Tab'))

  // 4. 200 MB printed: frame gaps, and the time a sidebar toggle takes meanwhile.
  await page.evaluate(() => {
    window.__gaps = []
    let last = performance.now()
    const tick = (now) => {
      window.__gaps.push(now - last)
      last = now
      if (!window.__stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const floodStart = Date.now()
  await page.keyboard.type(`yes ${'x'.repeat(99)} | head -c 200000000; echo flood-$((1+1))-done\n`)
  let peak = 0
  const toggles = []
  for (;;) {
    peak = Math.max(peak, memory(app.process().pid))
    const done = await page.evaluate(() => window.__test.screen().includes('flood-2-done'))
    if (done) break
    const t = Date.now()
    await page.keyboard.press('Control+Shift+B')
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
    toggles.push(Date.now() - t)
    await page.waitForTimeout(150)
    if (Date.now() - floodStart > 30000) throw new Error('the flood did not end')
  }
  result.flood200MB = {
    seconds: Math.round((Date.now() - floodStart) / 100) / 10,
    frameGapMs: stats(await page.evaluate(() => ((window.__stop = true), window.__gaps))),
    sidebarToggleMs: stats(toggles),
    peakWindowMemoryMB: peak,
    memoryAfterMB: (await page.waitForTimeout(2000), memory(app.process().pid)),
  }
  if (await page.evaluate(() => window.__test.view().sidebarHidden)) await page.keyboard.press('Control+Shift+B')

  // 5. Four panes: typing in one while the others rest, print as agents do, and print without end.
  const shown = []
  for (const key of ['E', 'O', 'E']) {
    const before = await page.evaluate(() => window.__test.view().current)
    await page.keyboard.press(`Control+Shift+${key}`)
    await page.waitForFunction((b) => window.__test.view().current !== b, before)
    await promptShown()
    shown.push(await page.evaluate(() => window.__test.view().current))
    await page.keyboard.type(`echo chat-number-${5 + shown.length}\n`)
    await page.waitForFunction((n) => window.__test.screen().includes(`\nchat-number-${n}`), 5 + shown.length)
  }
  const here = shown.pop()
  const others = await page.evaluate((h) => window.__test.report().onScreen.filter((c) => c !== h), here)
  result.panes = { onScreen: others.length + 1, restingMs: await typing(100) }
  // The last tab, and the first one, which takes its pane and gives it back.
  result.panes.switchAliveMs = await switches(Array.from({ length: 20 }, (_, i) => (i % 2 ? 'Control+Shift+Tab' : 'Control+Tab')))
  await page.keyboard.press('Control+U')
  const busy = async (command) => {
    for (const chat of others) core.input(chat, `${command}\r`)
    await page.waitForTimeout(700)
    const ms = await typing(100)
    const from = Date.now()
    for (const chat of others) core.input(chat, '\x03')
    // Stopped, and everything they printed is drawn.
    for (const chat of others) await page.waitForFunction((c) => /[%$#]\s*$/.test(window.__test.screen(c)), chat, { timeout: 30000 })
    await page.waitForFunction(() => window.__test.report().owed === 0)
    return { ...ms, quietAfterMs: Date.now() - from }
  }
  // 20 lines in colour, 20 times a second.
  const agent = join(sb.dir, 'agent.mjs')
  writeFileSync(agent, "setInterval(() => console.log('\\x1b[32m+\\x1b[0m  some words of a line that an agent writes\\n'.repeat(20)), 50)\n")
  result.panes.steadyMs = await busy(`${process.execPath} ${agent}`)
  result.panes.endlessMs = await busy('yes')
  result.panes.memoryMB = memory(app.process().pid)

  // 6. History search with 120 old chats.
  for (let i = 0; i < 120; i++) {
    const chat = await core.request('chat.create', { cols: 80, rows: 24 })
    core.input(chat.id, ` true\rtrue entry-${i}\r`)
    await new Promise((done) => setTimeout(done, 25))
    await core.request('chat.close', { chat: chat.id })
  }
  await page.waitForFunction(() => window.__test.view().history.length >= 100, null, { timeout: 8000 }).catch(() => {})
  result.historyEntries = await page.evaluate(() => window.__test.view().history.length)
  const searches = []
  await page.locator('.history > .hhead').click()
  const box = page.getByRole('textbox', { name: 'Search history' })
  await box.focus()
  await page.evaluate(() => {
    window.__search = []
    let t = null
    document.querySelector('.history input').addEventListener('input', (e) => (t = e.timeStamp), true)
    new MutationObserver(() => {
      if (t === null) return
      const from = t
      t = null
      requestAnimationFrame(() => requestAnimationFrame(() => window.__search.push(performance.now() - from)))
    }).observe(document.querySelector('.hlist'), { childList: true, subtree: true })
  })
  for (const query of ['entry-1', 'entry-2', '', 'entry-11', '', 'zzz', '', 'entry', 'entry-3', '']) {
    const n = await page.evaluate(() => window.__search.length)
    await box.fill(query)
    await page.waitForFunction((n) => window.__search.length > n, n, { timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(40)
  }
  searches.push(...(await page.evaluate(() => window.__search)))
  result.historySearchMs = searches.length ? stats(searches) : 'not measured'
  await app.close()

  // 7. Launch without automation: from starting the program to its terminal attaching.
  await core.request('core.shutdown', { force: true })
  core.close()
  const fakeEnv = appEnv(sb, display)
  const bare = []
  const start = () => spawn(electronPath, ['--ozone-platform=wayland', `--user-data-dir=${sb.profile}`, root], { env: fakeEnv, stdio: 'ignore', cwd: root })
  const stop = (child) => new Promise((done) => (child.once('exit', done), child.kill('SIGTERM')))
  let child = start()
  core = await coreClient(sb.socket)
  await core.request('settings.setMainFolder', { path: sb.main })
  await core.request('chat.create', { cols: 100, rows: 30 })
  await stop(child)
  for (let i = 0; i < 5; i++) {
    const seen = (await core.request('test.calls')).length
    const from = Date.now()
    child = start()
    const attach = await waitFor(async () => (await core.request('test.calls')).slice(seen).find((c) => c.method === 'chat.attach'), 'the attach')
    bare.push(attach.at - from)
    await stop(child)
  }
  result.launchToAttachNoAutomationMs = stats(bare)
} finally {
  console.log(JSON.stringify(result, null, 1))
  await app?.close().catch(() => {})
  core?.close()
  await cleanUp(sb)
  display.stop()
}
