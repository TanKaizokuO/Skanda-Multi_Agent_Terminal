/** Terminal colours as plain values: reading theme files, what is kept of them, and what follows from them. */
import type { ITheme } from '@xterm/xterm'
import { DARK, LIGHT, PALETTES, type Palette } from './theme'

/** The palette chosen for light and for dark, by name. Without one the app's own colours show. */
export type Choice = { light?: string; dark?: string }

export const IMPORTED_MAX = 30
const NAME_MAX = 60

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const
type Ansi = (typeof ANSI)[number]
const bright = (name: Ansi) => `bright${name[0]!.toUpperCase()}${name.slice(1)}` as `bright${Capitalize<Ansi>}`

const REQUIRED = ['background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', ...ANSI, ...ANSI.map(bright)] as const
const OPTIONAL = ['selectionForeground'] as const
type Colors = ITheme & Record<(typeof REQUIRED)[number], string>

/** A message for the user: nothing of a file with one is used. */
export class ThemeError extends Error {}

/** `#rgb` or `#rrggbb`, with or without the `#`, as `#rrggbb` in small letters; null for anything else. */
function hex(value: unknown): string | null {
  const found = typeof value === 'string' ? /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim()) : null
  if (!found) return null
  const digits = found[1]!.toLowerCase()
  return `#${digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits}`
}

const channels = (color: string): [number, number, number] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number]

/** `share` of the second colour in the first. */
export function mix(from: string, to: string, share: number): string {
  const b = channels(to)
  return `#${channels(from)
    .map((a, i) => Math.round(a + (b[i]! - a) * share).toString(16).padStart(2, '0'))
    .join('')}`
}

function luminance(color: string): number {
  const [r, g, b] = channels(color).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** The contrast of two colours as WCAG counts it, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high! + 0.05) / (low! + 0.05)
}

/** Light text reads better on it than dark text. */
export const isDark = (background: string): boolean => contrast(background, '#ffffff') > contrast(background, '#000000')

/** Control and direction characters could make a name read as another. */
function cleanName(name: string): string {
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
  return [...clean].slice(0, NAME_MAX).join('').trim()
}

/** What a file gave, as a whole palette. The eight usual colours, background and text must be there. */
function palette(name: string, found: Partial<Record<string, string>>): Palette {
  const missing = ['background', 'foreground', ...ANSI].filter((key) => !found[key])
  if (missing.length) throw new ThemeError(`It has no ${missing.join(', ')} colour.`)
  const { background, foreground } = found as Record<string, string>
  const colors: Record<string, string> = {
    cursor: foreground!,
    cursorAccent: background!,
    selectionBackground: mix(background!, foreground!, 0.25),
  }
  for (const color of ANSI) colors[bright(color)] = found[color]!
  for (const key of [...REQUIRED, ...OPTIONAL]) if (found[key]) colors[key] = found[key]
  return { name: cleanName(name) || 'Imported theme', dark: isDark(background!), colors }
}

const GHOSTTY: Record<string, string> = {
  background: 'background',
  foreground: 'foreground',
  'cursor-color': 'cursor',
  'cursor-text': 'cursorAccent',
  'selection-background': 'selectionBackground',
  'selection-foreground': 'selectionForeground',
}

/** A Ghostty theme file: `key = value` lines. */
export function parseGhostty(text: string, name: string): Palette {
  const found: Record<string, string> = {}
  const unquoted = (value: string) => value.trim().replace(/^"(.*)"$|^'(.*)'$/, '$1$2')
  text.split(/\r?\n/).forEach((line, at) => {
    const setting = /^\s*([a-z0-9-]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!setting) return
    let [, key, value] = setting as unknown as [string, string, string]
    let field = GHOSTTY[key]
    if (key === 'palette') {
      const entry = /^(\d+)\s*=\s*(.*)$/.exec(unquoted(value))
      if (!entry) throw new ThemeError(`Line ${at + 1}: a palette entry reads like “palette = 1=#ff0000”.`)
      const index = Number(entry[1])
      // The other 240 colours stay as the terminal has them.
      if (index > 15) return
      field = index < 8 ? ANSI[index] : bright(ANSI[index - 8]!)
      value = entry[2]!
    }
    if (!field) return
    value = unquoted(value.replace(/\s+#.*$/, ''))
    // Ghostty's way to say "as the cell is", which is also what happens without the line.
    if (value === 'cell-foreground' || value === 'cell-background') return
    const color = hex(value)
    if (!color) throw new ThemeError(`Line ${at + 1}: “${value.slice(0, 30)}” is not a colour like #1a2b3c.`)
    found[field] = color
  })
  return palette(name, found)
}

/**
 * The YAML of a Warp theme, which is only names with values, nested by indentation. Read into paths such as
 * `terminal_colors.normal.red`, in the order of the file. Anything else in it is refused.
 */
function paths(text: string): Map<string, string> {
  const found = new Map<string, string>()
  const open: { indent: number; key: string }[] = []
  text.split(/\r?\n/).forEach((line, at) => {
    // Comments, empty lines, the start of a document and lists, which no colour is in.
    if (/^\s*(#.*)?$|^---\s*$|^\s*-(\s|$)/.test(line)) return
    const entry = /^( *)([\w-]+|"[\w-]+"|'[\w-]+')\s*:(?:\s+(.*))?$/.exec(line)
    if (!entry) throw new ThemeError(`Line ${at + 1} is not part of a Warp theme.`)
    const indent = entry[1]!.length
    while (open.length && open.at(-1)!.indent >= indent) open.pop()
    open.push({ indent, key: entry[2]!.replace(/["']/g, '') })
    const rest = (entry[3] ?? '').trim()
    const value = /^"((?:[^"\\]|\\.)*)"|^'((?:[^']|'')*)'/.exec(rest)
    const plain = value ? (value[1] ?? value[2]!) : rest.replace(/(^|\s+)#.*$/, '')
    if (plain) found.set(open.map((o) => o.key).join('.'), plain)
  })
  return found
}

export function parseWarp(text: string, fileName: string): Palette {
  const values = paths(text)
  const found: Record<string, string> = {}
  /** A colour, or of a gradient its first one. */
  const take = (path: string, field: string) => {
    const value = values.get(path) ?? [...values].find(([key]) => key.startsWith(`${path}.`))?.[1]
    if (value === undefined) return
    const color = hex(value)
    if (!color) throw new ThemeError(`${path}: “${value.slice(0, 30)}” is not a colour like #1a2b3c.`)
    found[field] = color
  }
  take('background', 'background')
  take('foreground', 'foreground')
  // Warp draws its cursor in the accent colour unless the theme says otherwise.
  take('accent', 'cursor')
  take('cursor', 'cursor')
  for (const color of ANSI) {
    take(`terminal_colors.normal.${color}`, color)
    take(`terminal_colors.bright.${color}`, bright(color))
  }
  return palette(values.get('name') ?? fileName.replace(/\.ya?ml$/i, ''), found)
}

/** Either kind, told apart by the name and the shape of the file. */
export function parseTheme(text: string, fileName: string): Palette {
  const warp = /\.ya?ml$/i.test(fileName) || /^terminal_colors\s*:/m.test(text)
  return (warp ? parseWarp : parseGhostty)(text.replace(/^\uFEFF/, ''), fileName)
}

/** The name, or with a number behind it when that one is taken. */
export function freeName(name: string, imported: Palette[]): string {
  const taken = new Set([...PALETTES, ...imported].map((p) => p.name).concat('Skanda'))
  let free = name
  for (let n = 2; taken.has(free); n++) free = `${name} ${n}`
  return free
}

/** The imported palettes as they were stored, checked again: only names and colours of the right form pass. */
export function readImported(stored: unknown): Palette[] {
  const kept: Palette[] = []
  for (const entry of Array.isArray(stored) ? stored : []) {
    const { name, colors } = (entry ?? {}) as { name?: unknown; colors?: Record<string, unknown> }
    if (typeof name !== 'string' || !cleanName(name) || !colors || !REQUIRED.every((key) => hex(colors[key]))) continue
    const clean = Object.fromEntries([...REQUIRED, ...OPTIONAL].flatMap((key) => (hex(colors[key]) ? [[key, hex(colors[key])!]] : [])))
    kept.push({ name: freeName(cleanName(name), kept), dark: isDark(clean.background!), colors: clean })
    if (kept.length === IMPORTED_MAX) break
  }
  return kept
}

/** The palette chosen for this side, if it is still there and of this kind. */
export function chosenPalette(dark: boolean, choice: Choice, imported: Palette[]): Palette | undefined {
  const name = dark ? choice.dark : choice.light
  return [...PALETTES, ...imported].find((p) => p.name === name && p.dark === dark)
}

/** What xterm is given. Without a choice this is the app's own theme, unchanged. */
export function terminalTheme(dark: boolean, chosen: Palette | undefined): ITheme {
  const own = dark ? DARK : LIGHT
  if (!chosen) return own
  const { scrollbarSliderBackground, scrollbarSliderHoverBackground, scrollbarSliderActiveBackground } = own
  return { scrollbarSliderBackground, scrollbarSliderHoverBackground, scrollbarSliderActiveBackground, ...chosen.colors }
}

/** Marks of a search for a chosen palette: its yellow laid on its background, thinly and then thickly. */
export function searchMarks(colors: ITheme) {
  const { background, yellow } = colors as Colors
  return {
    matchBackground: mix(background, yellow, 0.3),
    matchOverviewRuler: mix(background, yellow, 0.7),
    activeMatchBackground: mix(background, yellow, 0.65),
    activeMatchColorOverviewRuler: yellow,
  }
}

/** The colour, moved towards black or white until it reads on the background. 3 is what the terminal asks for too. */
function readable(color: string, background: string): string {
  const end = isDark(background) ? '#ffffff' : '#000000'
  let out = color
  for (let share = 0.1; contrast(out, background) < 3 && share <= 1; share += 0.1) out = mix(color, end, share)
  return out
}

/** The variables of styles.css that the file panes are drawn with, taken from a chosen palette. */
export function paneColors(colors: ITheme): Record<string, string> {
  const c = colors as Colors
  const on = (color: string) => readable(color, c.background)
  const text = on(c.foreground)
  const quiet = on(mix(c.foreground, c.background, 0.3))
  return {
    '--pane': c.background,
    '--text': text,
    '--muted': text,
    '--faint': quiet,
    '--quiet': quiet,
    '--select': c.selectionBackground,
    '--c-green': on(c.green),
    '--c-yellow': on(c.yellow),
    '--c-blue': on(c.blue),
    '--c-magenta': on(c.magenta),
    '--c-cyan': on(c.cyan),
    '--clay': on(c.red),
  }
}

export const PANE_VARS = Object.keys(paneColors(DARK))
