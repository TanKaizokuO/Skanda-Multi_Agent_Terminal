/** Paths as the core gives them, only ever for showing. */
// macOS and Windows ignore case in paths, as the core does.
const platform = typeof window === 'undefined' ? '' : window.app?.platform
const fold = (path: string): string => (platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path)

export function within(path: string, root: string): boolean {
  const [p, r] = [fold(path), fold(root)]
  if (p === r) return true
  const end = r.at(-1)
  if (end === '/' || end === '\\') return p.startsWith(r)
  return p.startsWith(r + '/') || p.startsWith(r + '\\')
}

export const tilde = (path: string, home: string): string =>
  home && within(path, home) ? '~' + path.slice(home.length) : path

export function baseName(path: string, home = ''): string {
  if (fold(path) === fold(home)) return '~'
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** "2h", "3d", "2w": how long ago, without words. */
export function age(then: number, now = Date.now()): string {
  const minutes = Math.floor((now - then) / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`
  const days = Math.floor(minutes / 60 / 24)
  if (days < 14) return `${days}d`
  if (days < 365) return `${Math.floor(days / 7)}w`
  return `${Math.floor(days / 365)}y`
}
