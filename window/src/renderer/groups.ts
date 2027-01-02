/** How the sidebar lays out what the core says. The core decides which folder a chat belongs to, and which folders are one. */
import type { Chat, State } from '../shared/protocol'
import { baseName, tilde, within } from './paths'

export type Folder = { path: string; label: string }
/** `parts` are the folders the user has put into this one. */
export type Group = Folder & { pinned: boolean; parts: Folder[]; chats: Chat[] }

const place = (chat: Chat): number => chat.order ?? chat.id

/** The folder that `folder` is shown under: the one it was put into, else itself. */
export const shownIn = (state: State, folder: string): string => state.joined?.find((j) => j.path === folder)?.into ?? folder

/** The pins with a place of their own in the sidebar. */
export const pins = (state: State): string[] => state.pinned.filter((path) => shownIn(state, path) === path)

export function groups(state: State): Group[] {
  const map = new Map<string, Chat[]>(pins(state).map((path) => [path, []]))
  for (const chat of [...state.chats].sort((a, b) => place(a) - place(b))) {
    const folder = shownIn(state, chat.folder)
    const list = map.get(folder)
    if (list) list.push(chat)
    else map.set(folder, [chat])
  }
  const pinned = new Set(state.pinned)
  const joined = state.joined ?? []
  const listed = [...map.keys(), ...joined.filter((j) => map.has(j.into)).map((j) => j.path)]
  const named = (path: string): Folder => ({ path, label: label(path, listed, state.home) })
  return [...map].map(([path, chats]) => ({
    ...named(path),
    chats: led(chats),
    pinned: pinned.has(path),
    parts: joined.filter((j) => j.into === path).map((j) => named(j.path)),
  }))
}

/** The open workers of a chat. */
export const workersOf = (chats: Chat[], { key }: Chat): Chat[] => chats.filter((c) => c.parent === key)

/** The open Orchestrator that started `chat`, if one did. */
export const leadOf = (chats: Chat[], chat: Chat): Chat | undefined => (chat.parent ? chats.find((c) => c.key === chat.parent) : undefined)

/** The same chats, each worker below its Orchestrator. */
const led = (chats: Chat[]): Chat[] => chats.filter((c) => !leadOf(chats, c)).flatMap((c) => [c, ...workersOf(chats, c)])

/** The small text beside a chat: where it is, when that is not the folder it is listed under. */
export function whereIn(group: Group, { folder, cwd }: Chat, home: string): string | null {
  if (cwd === group.path) return null
  const part = group.parts.find((p) => p.path === folder)
  if (part && within(cwd, folder)) return part.label + cwd.slice(folder.length)
  return within(cwd, group.path) ? baseName(cwd, home) : tilde(cwd, home)
}

/** The folder `chat` came with, when the user has put that one into the folder it is listed under. */
export function partOf(state: State, chat: Chat): { part: Folder; into: Folder } | null {
  const group = groups(state).find((g) => g.chats.some((c) => c.id === chat.id))
  const part = group?.parts.find((p) => p.path === chat.folder)
  return group && part ? { part, into: group } : null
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
  return groups(state).find((g) => g.chats.some((c) => c.id === id))?.chats ?? []
}

/**
 * A number for each chat that shares its name with another in its folder. The oldest
 * is 1 wherever it stands, so that moving a tab does not rename it.
 */
export function numbers(state: State): Map<number, number> {
  const same = new Map<string, number[]>()
  for (const { id, folder, title } of [...state.chats].sort((a, b) => a.id - b.id)) {
    const key = `${shownIn(state, folder)}\0${title}`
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

/** The list with `from` moved next to `to`: unless said, after it when moving down, before it when moving up. */
export function moved<T>(pinned: T[], from: T, to: T, after = pinned.indexOf(from) < pinned.indexOf(to)): T[] {
  const a = pinned.indexOf(from)
  const b = pinned.indexOf(to)
  if (a < 0 || b < 0 || a === b) return pinned
  const next = pinned.filter((p) => p !== from)
  next.splice(next.indexOf(to) + (after ? 1 : 0), 0, from)
  return next
}
