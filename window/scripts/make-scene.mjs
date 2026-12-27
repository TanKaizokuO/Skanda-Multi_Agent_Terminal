/**
 * Paints the dusk behind the title bar and sidebar, blurred once, into two
 * small pictures. Run with `pnpm scene`; the results are kept in the repo.
 */
import { app, BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const assets = join(dirname(fileURLToPath(import.meta.url)), '../src/renderer/assets')

const THEMES = {
  light: {
    sky: [['0', '#b9d0da'], ['.26', '#d3e0e1'], ['.46', '#ece8df'], ['.62', '#f7ddc6'], ['.74', '#f3cdb4'], ['1', '#c9d3d0']],
    sun: '#fff1d6', halo: ['255,226,178', 0.85], star: 0, brightness: 1,
    ridges: ['#b3c2c3', '#98afb0', '#7c999b', '#66858a', '#4e6a71'], mist: '#f3e6da',
  },
  dark: {
    sky: [['0', '#0b1420'], ['.24', '#17293b'], ['.42', '#2f4a5c'], ['.55', '#6d6f72'], ['.66', '#c58a6b'], ['.74', '#eeb079'], ['1', '#1d2b36']],
    sun: '#ffdcae', halo: ['245,168,104', 0.6], star: 0.75, brightness: 0.74,
    ridges: ['#77635f', '#4d505b', '#33414e', '#212f3b', '#121b24'], mist: '#e3a57c',
  },
}

/** Runs in the page: the scene of mock/looks/glass.html, then one blur. */
function paint(t) {
  const W = 1600, H = 1000
  const random = (seed) => {
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let i = 0; i < 4; i++) next()
    return next
  }
  const ridge = (y, rough, seed, peaks) => {
    const rnd = random(seed)
    let pts = Array.from({ length: peaks * 2 + 1 }, (_, i) => y + (i % 2 ? -1 : 0.55) * rough * (0.15 + rnd() * 0.85))
    let amp = rough * 0.34
    for (let k = 0; k < 5; k++) {
      const next = []
      pts.forEach((p, i) => {
        next.push(p)
        if (i < pts.length - 1) next.push((p + pts[i + 1]) / 2 + (rnd() - 0.5) * amp)
      })
      pts = next
      amp *= 0.52
    }
    return new Path2D('M0 ' + H + pts.map((p, i) => 'L' + ((i * W) / (pts.length - 1)).toFixed(1) + ' ' + p.toFixed(1)).join('') + 'L' + W + ' ' + H + 'Z')
  }

  const scene = new OffscreenCanvas(W, H)
  const c = scene.getContext('2d')
  const vertical = (y0, y1, stops) => {
    const g = c.createLinearGradient(0, y0, 0, y1)
    for (const [at, colour] of stops) g.addColorStop(Number(at), colour)
    return g
  }
  c.fillStyle = vertical(0, H, t.sky)
  c.fillRect(0, 0, W, H)
  const rnd = random(1301)
  c.fillStyle = `rgba(255,255,255,${t.star})`
  for (let i = 0; i < 70; i++) {
    const x = rnd() * W, y = rnd() * 340 + 6
    c.beginPath()
    c.arc(x, y, i % 7 ? 1.6 : 2.6, 0, 7)
    c.fill()
  }
  const halo = c.createRadialGradient(250, 650, 0, 250, 650, 330)
  halo.addColorStop(0, `rgba(${t.halo[0]},${t.halo[1]})`)
  halo.addColorStop(1, `rgba(${t.halo[0]},0)`)
  c.fillStyle = halo
  c.fillRect(0, 0, W, H)
  c.fillStyle = t.sun
  c.beginPath()
  c.arc(250, 668, 46, 0, 7)
  c.fill()
  const mist = (y, height) => {
    const g = c.createLinearGradient(0, y, 0, y + height)
    g.addColorStop(0, t.mist + '00')
    g.addColorStop(0.55, t.mist + '42')
    g.addColorStop(1, t.mist + '00')
    c.fillStyle = g
    c.fillRect(0, y, W, height)
  }
  const hill = (colour, path) => {
    c.fillStyle = colour
    c.fill(path)
  }
  hill(t.ridges[0], ridge(640, 150, 41, 4))
  mist(560, 190)
  hill(t.ridges[1], ridge(722, 140, 977, 3))
  mist(660, 170)
  hill(t.ridges[2], ridge(810, 110, 2311, 4))
  hill(t.ridges[3], ridge(890, 84, 3111, 3))
  hill(t.ridges[4], ridge(958, 56, 5903, 5))

  // Half size is plenty for something this soft. Drawn past the edges, so the blur does not fade them.
  const out = new OffscreenCanvas(800, 500)
  const o = out.getContext('2d')
  o.filter = `blur(17px) saturate(1.45) brightness(${t.brightness})`
  o.drawImage(scene, -40, -25, 880, 550)
  return out.convertToBlob({ type: 'image/webp', quality: 0.92 }).then(
    (blob) =>
      new Promise((done) => {
        const reader = new FileReader()
        reader.onload = () => done(reader.result)
        reader.readAsDataURL(blob)
      }),
  )
}

app.commandLine.appendSwitch('ozone-platform', 'headless')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('data:text/html,<!doctype html><title>scene</title>')
  for (const [name, theme] of Object.entries(THEMES)) {
    const url = await window.webContents.executeJavaScript(`(${paint})(${JSON.stringify(theme)})`)
    const bytes = Buffer.from(url.split(',')[1], 'base64')
    writeFileSync(join(assets, `scene-${name}.webp`), bytes)
    console.log(`scene-${name}.webp ${bytes.length} bytes`)
  }
  app.quit()
})
