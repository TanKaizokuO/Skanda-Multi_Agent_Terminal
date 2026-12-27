/** What this computer remembers about the window. */
import { app, screen, type Rectangle } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Theme } from '../shared/bridge'

type Prefs = { theme: Theme; notifications: boolean; bounds: Rectangle | null; maximized: boolean }

export const isTheme = (v: unknown): v is Theme => v === 'system' || v === 'light' || v === 'dark'
const file = () => join(app.getPath('userData'), 'prefs.json')
let prefs: Prefs = { theme: 'system', notifications: true, bounds: null, maximized: false }

export const getPrefs = (): Prefs => prefs

export function loadPrefs(): void {
  try {
    const { theme, notifications, bounds, maximized } = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Prefs>
    prefs = {
      theme: isTheme(theme) ? theme : 'system',
      notifications: notifications !== false,
      bounds: bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) ? bounds : null,
      maximized: maximized === true,
    }
  } catch {
    // The first start, or a file that cannot be read: the usual settings.
  }
}

export function savePrefs(patch: Partial<Prefs>): void {
  prefs = { ...prefs, ...patch }
  try {
    writeFileSync(file(), JSON.stringify(prefs))
  } catch {
    // The choice then lasts until the app closes.
  }
}

/** Where the window was, unless that place is on a screen no longer there. */
export function lastBounds(): Partial<Rectangle> {
  const { bounds } = prefs
  if (!bounds) return { width: 1280, height: 820 }
  const area = screen.getDisplayMatching(bounds).workArea
  const size = { width: Math.min(bounds.width, area.width), height: Math.min(bounds.height, area.height) }
  // Its title bar must be in reach.
  const there = bounds.y >= area.y - 8 && bounds.y < area.y + area.height - 40 && bounds.x < area.x + area.width - 100 && bounds.x + size.width > area.x + 100
  return there ? { x: bounds.x, y: bounds.y, ...size } : size
}
