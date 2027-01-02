import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readThemeFile, THEME_MAX } from '../../src/main/theme-file'
import { DARK, LIGHT, PALETTES } from '../../src/renderer/theme'
import {
  chosenPalette, contrast, freeName, IMPORTED_MAX, isDark, paneColors, parseGhostty, parseTheme, parseWarp, readImported, searchMarks, terminalTheme, ThemeError,
} from '../../src/renderer/themes'

/** Real files of both kinds; SOURCES.txt in that folder says where from. */
const file = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/themes', name), 'utf8')
const built = (name: string) => PALETTES.find((p) => p.name === name)!

const NORMAL = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const ghostty = (extra = '', without = -1) =>
  ['background = #101010', 'foreground = #f0f0f0', ...NORMAL.flatMap((_, i) => (i === without ? [] : [`palette = ${i}=#20304${i}`])), extra].join('\n')
const warp = (top = 'background: "#101010"') =>
  [top, 'foreground: "#f0f0f0"', 'terminal_colors:', '  normal:', ...NORMAL.map((name, i) => `    ${name}: "#20304${i}"`)].join('\n')

describe('with no choice made', () => {
  it('every colour is as it was before palettes', () => {
    expect(terminalTheme(true, chosenPalette(true, {}, []))).toBe(DARK)
    expect(terminalTheme(false, chosenPalette(false, {}, []))).toBe(LIGHT)
    expect(Object.values(DARK).join(' ')).toBe(
      '#0e1319 #dbe1e6 #f3ad6c #0e1319 #34465a #ffffff1f #ffffff33 #ffffff47 #646e7b #f0a18c #96d0a9 #e8ca93 #92b6e6 #ceacdd #93cbc8 #ccd3da #85919d #ffbaa8 #b2e3c1 #f7ddae #b4d0f6 #e3c6ee #b0e1de #f5f7f9',
    )
    expect(Object.values(LIGHT).join(' ')).toBe(
      '#fdfcfa #212a2e #a54b0e #fdfcfa #f3d9c4 #1b2d3224 #1b2d323a #1b2d3250 #212a2e #a23a26 #27683f #7d540b #2b5891 #7a4488 #186265 #697375 #5b6664 #bd4a2e #2e7d4b #93640c #386db0 #93539f #1d787c #848e90',
    )
  })

  it('a choice that is gone, or of the other kind, counts as none', () => {
    expect(chosenPalette(true, { dark: 'Removed since' }, [])).toBeUndefined()
    expect(chosenPalette(true, { dark: 'Catppuccin Latte' }, [])).toBeUndefined()
    expect(chosenPalette(true, { dark: 'Nord' }, [])?.name).toBe('Nord')
  })
})

describe('the built-in palettes', () => {
  it('are 8 to 10, at least three light, each listed as what it is', () => {
    expect(PALETTES.length).toBeGreaterThanOrEqual(8)
    expect(PALETTES.length).toBeLessThanOrEqual(10)
    expect(PALETTES.filter((p) => !p.dark).length).toBeGreaterThanOrEqual(3)
    expect(new Set(PALETTES.map((p) => p.name)).size).toBe(PALETTES.length)
    for (const p of PALETTES) expect(isDark(p.colors.background!), p.name).toBe(p.dark)
    // Each is whole: as it would have to be to be read back from storage.
    expect(readImported(PALETTES).map((p) => p.colors)).toEqual(PALETTES.map((p) => p.colors))
  })

  it('show the selection, the cursor and the marks of a search', () => {
    for (const { name, colors } of PALETTES) {
      const seen = (color: string) => contrast(colors.background!, color)
      const marks = searchMarks(colors)
      expect(seen(colors.selectionBackground!), name).toBeGreaterThan(1.2)
      expect(seen(colors.cursor!), name).toBeGreaterThan(2)
      expect(seen(marks.matchBackground), name).toBeGreaterThan(1.2)
      expect(seen(marks.activeMatchBackground), name).toBeGreaterThan(1.5)
    }
  })

  it('are readable in the file panes', () => {
    for (const { name, colors } of PALETTES) {
      const pane = paneColors(colors)
      for (const [key, color] of Object.entries(pane)) {
        if (key !== '--pane' && key !== '--select') expect(contrast(pane['--pane']!, color), `${name} ${key}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('match their authors’ files', () => {
    for (const [name, source] of [['Catppuccin Mocha', 'catppuccin-mocha'], ['Catppuccin Latte', 'catppuccin-latte'], ['Dracula', 'dracula']] as const) {
      const { selectionForeground: _, ...colors } = parseGhostty(file(source), name).colors
      expect(built(name).colors, name).toEqual(colors)
    }
  })
})

describe('a Ghostty theme file', () => {
  it('gives the colours of the file', () => {
    const theme = parseTheme(file('dracula'), 'dracula')
    expect(theme).toMatchObject({ name: 'dracula', dark: true })
    expect(theme.colors).toMatchObject({
      background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', cursorAccent: '#282a36', selectionBackground: '#44475a', selectionForeground: '#f8f8f2',
      black: '#21222c', red: '#ff5555', white: '#f8f8f2', brightBlack: '#6272a4', brightWhite: '#ffffff',
    })
    // Catppuccin writes some colours without the #.
    expect(parseTheme(file('catppuccin-latte'), 'catppuccin-latte')).toMatchObject({ dark: false, colors: { background: '#eff1f5', cursor: '#dc8a78', brightCyan: '#2d9fa8' } })
  })

  it('may have comments, quotes, short colours and settings that are not colours', () => {
    const text = ghostty(['# a comment', 'background = "123"  # after the value', "cursor-color = '#ABCDEF'", 'cursor-text = cell-background', 'palette = 200=#ffffff', 'font-family = Evil', 'command = rm -rf /'].join('\r\n'))
    const { colors } = parseGhostty(`\uFEFF${text}`.slice(1), 'x')
    expect(colors).toMatchObject({ background: '#112233', cursor: '#abcdef', cursorAccent: '#112233', brightRed: '#203041' })
    expect(Object.keys(colors).length).toBe(21)
  })

  it('is refused when broken', () => {
    expect(() => parseGhostty(ghostty('', 3), 'x')).toThrow('It has no yellow colour.')
    expect(() => parseGhostty(ghostty('background = url(https://x)'), 'x')).toThrow(/Line \d+: “url\(https:\/\/x\)” is not a colour/)
    expect(() => parseGhostty(ghostty('palette = #ff0000'), 'x')).toThrow(ThemeError)
    expect(() => parseGhostty('<html></html>', 'x')).toThrow('It has no background, foreground,')
    expect(() => parseTheme('', 'x')).toThrow(ThemeError)
  })
})

describe('a Warp theme file', () => {
  it('gives the colours of the file, the accent as the cursor', () => {
    const theme = parseTheme(file('warp-dracula.yaml'), 'warp-dracula.yaml')
    expect(theme).toMatchObject({ name: 'warp-dracula', dark: true })
    expect(theme.colors).toMatchObject({
      background: '#282a36', foreground: '#f8f8f2', cursor: '#bd93f9', black: '#000000', blue: '#bd93f9', white: '#bbbbbb', brightBlack: '#555555', brightWhite: '#ffffff',
    })
    expect(parseTheme(file('warp-solarized_light.yaml'), 'solarized_light.yml')).toMatchObject({ dark: false, colors: { background: '#fdf6e3', foreground: '#586e75', yellow: '#b58900' } })
  })

  it('takes its name, and of a gradient the first colour', () => {
    const theme = parseWarp(`---\nname: 'My theme' # mine\n${warp('background:\n  top: "#002b36"\n  bottom: "#ffffff"')}\nbackground_image:\n  path: a.jpg\n`, 'f.yaml')
    expect(theme).toMatchObject({ name: 'My theme', colors: { background: '#002b36', brightGreen: '#203042' } })
  })

  it('is refused when broken', () => {
    expect(() => parseWarp(warp('background_image:\n  path: a.jpg'), 'x.yaml')).toThrow('It has no background colour.')
    // Without quotes a # starts a comment in YAML.
    expect(() => parseWarp(warp('background: #101010'), 'x.yaml')).toThrow('It has no background colour.')
    expect(() => parseWarp(warp('background: red'), 'x.yaml')).toThrow('background: “red” is not a colour')
    expect(() => parseWarp(warp('{{{'), 'x.yaml')).toThrow('Line 1 is not part of a Warp theme.')
    expect(() => parseWarp(warp().replace('    red', '\tred'), 'x.yaml')).toThrow(ThemeError)
  })
})

describe('what is kept of an imported theme', () => {
  const theme = parseGhostty(ghostty(), 'Mine')

  it('only a cleaned name of limited length', () => {
    expect(parseGhostty(ghostty(), ' a\u202Eb\u0007c\n ').name).toBe('abc')
    expect(parseGhostty(ghostty(), 'x'.repeat(200)).name).toHaveLength(60)
    expect(parseGhostty(ghostty(), '\u200B').name).toBe('Imported theme')
  })

  it('a number behind a name that is taken', () => {
    expect(freeName('Mine', [])).toBe('Mine')
    expect(freeName('Mine', [theme, { ...theme, name: 'Mine 2' }])).toBe('Mine 3')
    expect(freeName('Nord', [])).toBe('Nord 2')
  })

  it('is checked again when it is read', () => {
    const stored = [
      { ...theme, dark: false, colors: { ...theme.colors, extendedAnsi: ['x'], red: '#FF0000' } },
      { name: 'No colours' },
      { name: 'Bad', colors: { ...theme.colors, blue: 'url(x)' } },
      { colors: theme.colors },
      null,
    ]
    expect(readImported(stored)).toEqual([{ name: 'Mine', dark: true, colors: { ...theme.colors, red: '#ff0000' } }])
    expect(readImported('nonsense')).toEqual([])
    expect(readImported(Array.from({ length: 40 }, () => theme))).toHaveLength(IMPORTED_MAX)
  })
})

it('reads a picked file only up to 64 KiB', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theme-'))
  try {
    writeFileSync(join(dir, 'fits'), 'x'.repeat(THEME_MAX))
    writeFileSync(join(dir, 'large'), 'x'.repeat(THEME_MAX + 1))
    expect(await readThemeFile(join(dir, 'fits'))).toEqual({ name: 'fits', text: 'x'.repeat(THEME_MAX) })
    expect(await readThemeFile(join(dir, 'large'))).toEqual({ name: 'large', error: expect.stringContaining('64 KiB') })
    expect(await readThemeFile(dir)).toMatchObject({ error: 'It is not a file.' })
    expect(await readThemeFile(join(dir, 'gone'))).toMatchObject({ error: 'It cannot be read.' })
  } finally {
    rmSync(dir, { recursive: true })
  }
})
