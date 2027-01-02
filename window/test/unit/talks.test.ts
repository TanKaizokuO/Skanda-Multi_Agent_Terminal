import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TalkItem } from '../../src/shared/protocol'
import { applied, draftOf, drawn, follow, heard, leave, matches, nextMatch, older, placeOf, plain, setDraft, talkOf, withOlder, type Talk } from '../../src/renderer/talks'

const item = (n: number, more: Partial<TalkItem> = {}): TalkItem => ({ n, kind: 'text', text: `text ${n}`, ...more })
const talk = (ns: number[], more: Partial<Talk> = {}): Talk => ({ state: 'open', why: null, items: ns.map((n) => item(n)), more: false, shortened: false, began: null, found: null, ...more })
const ns = (t: { items: TalkItem[] }) => t.items.map((i) => i.n)

describe('events of a conversation', () => {
  it('adds, changes and lets text grow', () => {
    let t = applied(talk([1, 3]), { event: 'talk.item', data: { chat: 1, item: item(5, { text: 'a' }) } })
    t = applied(t, { event: 'talk.text', data: { chat: 1, n: 5, text: 'b' } })
    t = applied(t, { event: 'talk.item', data: { chat: 1, item: item(3, { text: 'new' }) } })
    expect(t.items.map((i) => i.text)).toEqual(['text 1', 'new', 'ab'])
  })

  it('leaves out what was not loaded yet', () => {
    const t = talk([10, 11])
    expect(applied(t, { event: 'talk.item', data: { chat: 1, item: item(4) } })).toBe(t)
    expect(applied(t, { event: 'talk.text', data: { chat: 1, n: 4, text: 'x' } })).toBe(t)
  })

  it('holds no more than the core, and says so', () => {
    const t = applied(talk(Array.from({ length: 4000 }, (_, i) => i), { more: true }), { event: 'talk.item', data: { chat: 1, item: item(4000) } })
    expect([t.items.length, t.items[0]!.n, t.more, t.shortened]).toEqual([4000, 1, false, true])
  })

  it('puts older ones before, each once', () => {
    const t = withOlder(talk([5, 6], { more: true }), { items: [item(3), item(4), item(5)], more: false, shortened: true })
    expect([ns(t), t.more, t.shortened]).toEqual([[3, 4, 5, 6], false, true])
  })

  it('remembers where it began', () => {
    const t = talk([1, 2], { state: 'starting' })
    const open = applied(t, { event: 'talk.state', data: { chat: 1, state: 'open', why: null } })
    expect(open.began).toBe(2)
    const again = applied(applied(open, { event: 'talk.item', data: { chat: 1, item: item(3) } }), { event: 'talk.state', data: { chat: 1, state: 'open', why: null } })
    expect(again.began).toBe(2)
  })
})

describe('the search', () => {
  const items = [item(1, { text: 'One fish' }), item(2, { kind: 'thinking', text: 'fish' }), item(3, { kind: 'tool', text: '', tool: 'Read', about: 'fish.txt' }), item(4, { kind: 'ask', state: 'waiting', text: '', about: 'fish' }), item(5, { text: 'two FISH' })]
  it('finds what can be seen', () => {
    expect(matches(items, 'fish')).toEqual([1, 3, 5])
    expect(matches(items, '')).toEqual([])
  })
  it('goes up, down and round', () => {
    expect([nextMatch([1, 3, 5], null, 0), nextMatch([1, 3, 5], 5, -1), nextMatch([1, 3, 5], 1, -1), nextMatch([1, 3, 5], 5, 1), nextMatch([], 1, 1)]).toEqual([5, 3, 5, 1, null])
  })
})

it('shows characters that hide or turn others round', () => {
  expect(plain('rm\u202Egnp.\u200bexe\x1b[2K\r\n\tok é 中 👍')).toBe('rm‹U+202E›gnp.‹U+200B›exe‹U+001B›[2K‹U+000D›\n\tok é 中 👍')
})

it('draws what is in sight and a little more', () => {
  const tops = Array.from({ length: 2001 }, (_, i) => i * 50)
  expect(drawn(tops, 50_000, 500, 100)).toEqual([998, 1013])
  expect(drawn(tops, 0, 500, 100)).toEqual([0, 13])
  expect(drawn(tops, 99_500, 500, 100)).toEqual([1988, 2000])
  expect(drawn([0], 0, 500, 100)).toEqual([0, 0])
  expect(placeOf([item(2), item(4)], 3)).toBe(1)
})

describe('with the core', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps what overtakes the first answer, and older ones only where they belong', async () => {
    let answer = (_: unknown) => {}
    vi.stubGlobal('window', { app: { request: () => new Promise((done) => (answer = done)) } })
    const followed = follow(7)
    heard({ event: 'talk.item', data: { chat: 7, item: item(9) } })
    answer({ ok: true, result: { state: 'open', why: null, items: [item(7), item(8)], more: true, shortened: false } })
    await followed
    expect(ns(talkOf(7))).toEqual([7, 8, 9])
    const asked = older(7)
    heard({ event: 'talk.reset', data: { chat: 7, state: 'open', why: null, items: [item(20)], more: true, shortened: false } })
    answer({ ok: true, result: { items: [item(6)], more: false, shortened: false } })
    await asked
    expect(ns(talkOf(7))).toEqual([20])
    leave(7)
    expect(talkOf(7).items).toEqual([])
  })
})

it('keeps what was typed for each chat', () => {
  setDraft('a', 'half')
  expect([draftOf('a', ''), draftOf('b', '')]).toEqual(['half', ''])
  setDraft('a', '')
  expect(draftOf('a', 'none')).toBe('none')
})
