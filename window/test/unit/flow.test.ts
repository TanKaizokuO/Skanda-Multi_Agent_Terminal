import { beforeEach, expect, test } from 'vitest'
import { AHEAD, BEHIND, Flow } from '../../src/main/flow'

let given: [number, number][]
let asked: unknown[]
let flow: Flow
const bytes = (n: number) => new Uint8Array(n)
const sum = (chat: number) => given.filter(([c]) => c === chat).reduce((all, [, n]) => all + n, 0)
const flood = (chat: number, size: number) => {
  for (let at = 0; at < size; at += 64 << 10) flow.output(chat, bytes(64 << 10))
}

beforeEach(() => {
  given = []
  asked = []
  flow = new Flow(
    (chat, b) => given.push([chat, b.length]),
    (method, params) => asked.push([method, params]),
  )
  for (const chat of [1, 2]) flow.asked('chat.attach', { chat, cols: 80, rows: 24 })
})

test('a chat that prints too fast waits, and the others do not', () => {
  flood(1, 2 << 20)
  expect(sum(1)).toBe(AHEAD)
  flow.output(2, bytes(1))
  expect(sum(2)).toBe(1)
  flow.drawn(1, 64 << 10)
  expect(sum(1)).toBe(AHEAD + (64 << 10))
  expect(asked).toEqual([])
})

test('everything arrives in order while it fits', () => {
  const seen: number[] = []
  flow = new Flow((_, b) => seen.push(b[0]!), () => {})
  flow.asked('chat.attach', { chat: 1, cols: 80, rows: 24 })
  for (let i = 0; i < 20; i++) flow.output(1, bytes(64 << 10).fill(i))
  for (let i = 0; i < 20; i++) flow.drawn(1, 64 << 10)
  expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => i))
})

test('one that falls far behind is let go, and comes back with the size it has by then', () => {
  flood(1, BEHIND + AHEAD + (64 << 10))
  expect(asked).toEqual([['chat.detach', { chat: 1 }]])
  flood(1, 1 << 20)
  flow.asked('chat.resize', { chat: 1, cols: 100, rows: 30 })
  flow.drawn(1, AHEAD - 1)
  expect(asked).toHaveLength(1)
  flow.drawn(1, 1)
  expect(asked[1]).toEqual(['chat.attach', { chat: 1, cols: 100, rows: 30 }])
  flow.output(1, bytes(7))
  expect(given.at(-1)).toEqual([1, 7])
})

test('a chat the page lets go of itself is not brought back', () => {
  flood(1, BEHIND + AHEAD + (64 << 10))
  flow.asked('chat.detach', { chat: 1 })
  flow.drawn(1, AHEAD)
  flow.output(1, bytes(5))
  expect(asked).toHaveLength(1)
  expect(sum(1)).toBe(AHEAD)
})
