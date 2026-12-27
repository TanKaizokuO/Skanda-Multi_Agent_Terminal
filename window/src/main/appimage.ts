/**
 * An AppImage runs from a temporary folder that is gone once the window closes, and sets
 * variables that point into it. The core and its shells live on, so they get neither.
 */
import { chmodSync, copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const OWN = ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']

/** Whether the app runs as an AppImage: not when only started from inside another one. */
export const inAppImage = (env: NodeJS.ProcessEnv, binary: string): boolean => !!env.APPIMAGE && !!env.APPDIR && inside(binary, env.APPDIR)

const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.replace(/\/*$/, '/'))

/** The variables as they were before the AppImage started. */
export function withoutAppImage(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const folder = env.APPDIR
  if (!folder) return env
  const clean: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(env)) {
    if (OWN.includes(name) || value === undefined) continue
    if (!value.includes(folder)) clean[name] = value
    else {
      const rest = value.split(':').filter((part) => part && !inside(part, folder))
      if (rest.length) clean[name] = rest.join(':')
    }
  }
  return clean
}

/** Copies the core to a folder that stays, and says where it is. */
export function keepCore(binary: string, folder: string): string {
  const kept = join(folder, 'core')
  const fresh = `${kept}.${process.pid}`
  try {
    mkdirSync(folder, { recursive: true })
    copyFileSync(binary, fresh)
    chmodSync(fresh, 0o755)
    // A core that is running keeps the file it was started from.
    renameSync(fresh, kept)
    return kept
  } catch {
    return binary
  }
}
