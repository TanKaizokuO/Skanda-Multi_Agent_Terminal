/** How the sidebar lays out what the core says. The core decides where a chat is listed. */
import type { Chat, State } from '../shared/protocol'
import { baseName } from './paths'

export type Group = { path: string; pinned: boolean; label: string; chats: Chat[] }

const place = (chat: Chat): number => chat.order ?? chat.id

export function groups(state: State): Group[] {
  const map = new Map<string, Chat[]>(state.pinned.map((path) => [path, []]))
  for (const chat of [...state.chats].sort((a, b) => place(a) - place(b))) {
    const list = map.get(chat.folder)
    if (list) list.push(chat)
    else map.set(chat.folder, [chat])
  }
  const pinned = new Set(state.pinned)
  return [...map].map(([path, chats]) => ({ path, chats, pinned: pinned.has(path), label: label(path, [...map.keys()], state.home) }))
}

/** The folder's own name; with its parent's too when another listed folder has the same name. */
function label(path: string, listed: string[], home: string): string {
  const name = baseName(path, home)
  const alone = listed.every((other) => other === path || baseName(other, home) !== name)
  return alone ? name : path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')
}

/** The chats from top to bottom. */
export const ordered = (state: State): Chat[] => groups(state).flatMap((g) => g.chats)

/** The chats, the one on screen last first. `shown` has the ids of those shown since the start, latest first. */
export function recent(state: State, shown: number[]): Chat[] {
  const rank = ({ id }: Chat) => (shown.includes(id) ? shown.indexOf(id) : shown.length)
  return state.chats.toSorted((a, b) => rank(a) - rank(b) || b.lastUsedAt - a.lastUsedAt)
}

/** The chats listed in the same folder as `id`, itself included: the tabs. */
export function mates(state: State, id: number | null): Chat[] {
  const folder = state.chats.find((c) => c.id === id)?.folder
  return ordered(state).filter((c) => c.folder === folder)
}

/**
 * A number for each chat that shares its name with another in its folder. The oldest
 * is 1 wherever it stands, so that moving a tab does not rename it.
 */
export function numbers(state: State): Map<number, number> {
  const same = new Map<string, number[]>()
  for (const { id, folder, title } of [...state.chats].sort((a, b) => a.id - b.id)) {
    const key = `${folder}\0${title}`
    same.set(key, [...(same.get(key) ?? []), id])
  }
  return new Map([...same.values()].filter((ids) => ids.length > 1).flatMap((ids) => ids.map((id, i) => [id, i + 1] as const)))
}

/** `chats` with `from` moved next to `to`. The places stay; the chats trade them. */
export function reordered(chats: Chat[], from: number, to: number): Chat[] {
  const next = moved(chats.map((c) => c.id), from, to)
  const places = chats.map(place).sort((a, b) => a - b)
  return next.map((id, i) => ({ ...chats.find((c) => c.id === id)!, order: places[i]! }))
}

/** The chat to show when `id` goes: a neighbour in its folder, else one above or below. */
export function neighbour(state: State, id: number): number | null {
  const all = ordered(state)
  const at = all.findIndex((c) => c.id === id)
  if (at < 0) return all[0]?.id ?? null
  const near = mates(state, id)
  const m = near.findIndex((c) => c.id === id)
  const next = near[m + 1] ?? near[m - 1] ?? all[at + 1] ?? all[at - 1]
  return next?.id ?? null
}

/** The list with `from` moved next to `to`: after it when moving down, before it when moving up. */
export function moved<T>(pinned: T[], from: T, to: T): T[] {
  const a = pinned.indexOf(from)
  const b = pinned.indexOf(to)
  if (a < 0 || b < 0 || a === b) return pinned
  const next = pinned.filter((p) => p !== from)
  next.splice(next.indexOf(to) + (a < b ? 1 : 0), 0, from)
  return next
}
