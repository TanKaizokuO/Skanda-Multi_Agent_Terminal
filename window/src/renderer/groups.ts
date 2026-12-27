/** How the sidebar lays out what the core says. The core decides where a chat is listed. */
import type { Chat, State } from '../shared/protocol'
import { baseName } from './paths'

export type Group = { path: string; pinned: boolean; label: string; chats: Chat[] }

export function groups(state: State): Group[] {
  const map = new Map<string, Chat[]>(state.pinned.map((path) => [path, []]))
  for (const chat of [...state.chats].sort((a, b) => a.id - b.id)) {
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

/** The chat to show when `id` goes: a neighbour in its folder, else one above or below. */
export function neighbour(state: State, id: number): number | null {
  const all = ordered(state)
  const at = all.findIndex((c) => c.id === id)
  if (at < 0) return all[0]?.id ?? null
  const mates = all.filter((c) => c.folder === all[at]!.folder)
  const m = mates.findIndex((c) => c.id === id)
  const next = mates[m + 1] ?? mates[m - 1] ?? all[at + 1] ?? all[at - 1]
  return next?.id ?? null
}

/** `pinned` with `from` moved next to `to`: after it when moving down, before it when moving up. */
export function moved(pinned: string[], from: string, to: string): string[] {
  const a = pinned.indexOf(from)
  const b = pinned.indexOf(to)
  if (a < 0 || b < 0 || a === b) return pinned
  const next = pinned.filter((p) => p !== from)
  next.splice(next.indexOf(to) + (a < b ? 1 : 0), 0, from)
  return next
}
