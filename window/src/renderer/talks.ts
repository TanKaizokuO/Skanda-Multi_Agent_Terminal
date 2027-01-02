/**
 * The conversations of chats that are not shown in a terminal. They are kept outside the store, so that text which
 * streams in draws one pane and not the window. A conversation that was shown once is followed until its chat goes
 * or returns to the terminal, so it comes back at once and where the user left it.
 */
import type { CoreEvent, TalkItem, TalkPart, TalkState } from '../shared/protocol'

export type Talk = TalkState &
  TalkPart & {
    /** The last item when it first ran, after which the line about permissions stands. Null before. */
    began: number | null
    /** The item that the search is at; `asked` counts, so that the same one can be shown again. */
    found: { n: number; asked: number } | null
  }
/** What the user looks at: an item and how far its top is below that of the pane; null at the end. */
export type Hold = { n: number; top: number } | null
type TalkEvent = Extract<CoreEvent, { event: `talk.${string}` }>

/** As many as the core keeps. */
const MOST = 4000

const nothing: Talk = { state: 'starting', why: null, items: [], more: false, shortened: false, began: null, found: null }

/** The place of an item in a list that `n` sorts, or that of the first one after it. */
export function placeOf(items: TalkItem[], n: number): number {
  let [from, to] = [0, items.length]
  while (from < to) {
    const middle = (from + to) >> 1
    if (items[middle]!.n < n) from = middle + 1
    else to = middle
  }
  return from
}

/** The line about permissions stands where the conversation first ran in this view. */
const begun = (talk: Talk): Talk => (talk.began === null && talk.state === 'open' ? { ...talk, began: talk.items.at(-1)?.n ?? -1 } : talk)

/** A conversation after one event. It is the same object when nothing changed. */
export function applied(talk: Talk, e: TalkEvent): Talk {
  const { items } = talk
  switch (e.event) {
    case 'talk.reset': {
      const { state, why, more, shortened } = e.data
      return begun({ ...talk, state, why, more, shortened, items: e.data.items })
    }
    case 'talk.state':
      return begun({ ...talk, state: e.data.state, why: e.data.why })
    case 'talk.text': {
      const at = placeOf(items, e.data.n)
      const item = items[at]
      return item?.n === e.data.n ? { ...talk, items: items.with(at, { ...item, text: item.text + e.data.text }) } : talk
    }
    case 'talk.item': {
      const { item } = e.data
      const at = placeOf(items, item.n)
      if (items[at]?.n === item.n) return { ...talk, items: items.with(at, item) }
      // One that `talk.older` has not given yet.
      if (at < items.length) return talk
      const next = [...items, item]
      return next.length <= MOST ? { ...talk, items: next } : { ...talk, items: next.slice(-MOST), more: false, shortened: true }
    }
  }
}

/** Put before the items there are; those that are there already stay. */
export const withOlder = (talk: Talk, part: TalkPart): Talk => ({
  ...talk,
  items: [...part.items.slice(0, placeOf(part.items, talk.items[0]?.n ?? Infinity)), ...talk.items],
  more: part.more,
  shortened: part.shortened,
})

/** Items whose words on screen hold a text. What is folded away is not looked at. */
export function matches(items: TalkItem[], query: string): number[] {
  const text = query.toLowerCase()
  const has = (words: string | undefined) => !!words && words.toLowerCase().includes(text)
  const shown = (i: TalkItem) => (i.state !== 'waiting' && ((i.kind !== 'thinking' && has(i.text)) || has(i.tool) || has(i.about)))
  return text ? items.filter(shown).map((i) => i.n) : []
}

/** The match to go to from the one at `from`: the latest while typing, then up or down from there, and round. */
export function nextMatch(all: number[], from: number | null, by: -1 | 0 | 1): number | null {
  if (!all.length) return null
  if (from === null || by === 0) return all.at(-1)!
  return (by < 0 ? all.findLast((n) => n < from) ?? all.at(-1) : all.find((n) => n > from) ?? all[0])!
}

/**
 * Characters that are not seen, or that turn the order of the others round, as a sign that can be read. What the user
 * is asked to allow must look like what it is.
 */
export const plain = (text: string): string =>
  // Line breaks and tabs are what they look like.
  text.replace(/[\0-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu, (c) => `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`)

/** Which rows to draw: those within `over` of the part that is seen. `tops` has one more entry, the end of the last. */
export function drawn(tops: number[], from: number, height: number, over: number): [first: number, end: number] {
  const at = (y: number) => {
    let [low, high] = [0, tops.length - 1]
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (tops[middle]! <= y) low = middle
      else high = middle - 1
    }
    return low
  }
  const last = tops.length - 1
  return last < 1 ? [0, 0] : [Math.min(at(from - over), last - 1), Math.min(at(from + height + over) + 1, last)]
}

const talks = new Map<number, Talk>()
/** Events that came while `talk.attach` was under way, which may overtake its answer. */
const early = new Map<number, TalkEvent[]>()
const loading = new Set<number>()
const listeners = new Set<() => void>()

/** Where the user was in each conversation. */
export const holds = new Map<number, Hold>()

export const talkOf = (chat: number): Talk => talks.get(chat) ?? nothing
export const onTalk = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function put(chat: number, talk: Talk): void {
  if (talks.get(chat) === talk) return
  talks.set(chat, talk)
  for (const listener of listeners) listener()
}

export function heard(e: TalkEvent): void {
  const { chat } = e.data
  const talk = talks.get(chat)
  if (talk) put(chat, applied(talk, e))
  else early.get(chat)?.push(e)
}

/** Follows the conversation of a chat from now on. */
export async function follow(chat: number): Promise<void> {
  if (talks.has(chat) || early.has(chat)) return
  const waiting: TalkEvent[] = []
  early.set(chat, waiting)
  const reply = await window.app.request('talk.attach', { chat })
  // Left and asked for again meanwhile.
  if (early.get(chat) !== waiting) return
  early.delete(chat)
  if (reply.ok) put(chat, waiting.reduce(applied, begun({ ...nothing, ...reply.result })))
}

/** The chat has gone, or is a terminal again. */
export function leave(chat: number): void {
  talks.delete(chat)
  early.delete(chat)
  holds.delete(chat)
}

/** The connection is gone: chat ids start again. What was typed is kept by the chat's key and stays. */
export function leaveAll(): void {
  for (const kept of [talks, early, holds]) kept.clear()
}

export async function older(chat: number): Promise<void> {
  const talk = talks.get(chat)
  const first = talk?.items[0]
  if (!talk?.more || !first || loading.has(chat)) return
  loading.add(chat)
  const reply = await window.app.request('talk.older', { chat, before: first.n })
  loading.delete(chat)
  const now = talks.get(chat)
  // After a reset the answer may not be the part before what is there.
  if (reply.ok && now && now.items[0]?.n === first.n) put(chat, withOlder(now, reply.result))
}

export const goTo = (chat: number, n: number | null): void => {
  const talk = talks.get(chat)
  if (talk) put(chat, { ...talk, found: n === null ? null : { n, asked: (talk.found?.asked ?? 0) + 1 } })
}

/** What the user has typed and not sent, by the key of the chat, and for a request with its name behind it. In memory only. */
const drafts = new Map<string, unknown>()
const typing = new Set<() => void>()
export const draftOf = <T>(key: string, none: T): T => (drafts.get(key) as T | undefined) ?? none
export function setDraft(key: string, value: unknown): void {
  if (value === undefined || value === '') drafts.delete(key)
  else drafts.set(key, value)
  for (const listener of typing) listener()
}
export const onDraft = (listener: () => void) => {
  typing.add(listener)
  return () => void typing.delete(listener)
}
