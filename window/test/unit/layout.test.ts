import { describe, expect, it } from 'vitest'
import { alone, boxes, boxOf, browserPane, chatPane, close, edges, filePane, idOf, kept, living, nudge, panes, put, resize, split, toward, withoutPages, type Layout, type Pane, type Side } from '../../src/renderer/layout'

const pane = chatPane
const chat = (p: Pane) => (p.type === 'chat' ? p.chat : p.type === 'file' ? p.path : p.page)
const [a, b, c, d, e] = [pane('a'), pane('b'), pane('c'), pane('d'), pane('e')]
const names = (l: Layout | null) => l && panes(l.tree).map(chat).join('')
const at = (l: Layout | null) => l && chat(l.at)
const split1 = (l: Layout, to: typeof a, side: Side, pane: typeof a) => split(l, to, side, pane)!

/** a at the left; b above c at the right. */
const three = split1(split1(alone(a), a, 'right', b), b, 'down', c)
/** Two by two: a d at the left, b c at the right. */
const four = split1(three, a, 'down', d)

describe('split', () => {
  it('halves a pane and gives the new one the keyboard', () => {
    expect([names(three), at(three)]).toEqual(['abc', 'c'])
    expect(boxes(three.tree).map(({ box }) => box)).toEqual([
      { x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ])
    expect(names(split(alone(a), a, 'left', b))).toBe('ba')
    expect(names(split(alone(a), a, 'up', b))).toBe('ba')
  })
  it('stops at four, but still moves one that is there', () => {
    expect(names(four)).toBe('adbc')
    expect(split(four, a, 'right', e)).toBeNull()
    expect(names(split(four, a, 'left', c))).toBe('cadb')
  })
  it('refuses a pane beside itself, and one that is not there', () => {
    expect(split(three, a, 'right', a)).toBeNull()
    expect(split(three, d, 'right', e)).toBeNull()
  })
})

describe('close', () => {
  it('gives the room and the keyboard to the neighbour', () => {
    const left = close(three, c)!
    expect([names(left), at(left)]).toEqual(['ab', 'b'])
    expect(boxOf(left.tree, b).h).toBe(1)
    expect(at(close({ ...three, at: a }, a))).toBe('b')
  })
  it('leaves the keyboard where it is when another pane goes', () => {
    expect(at(close(three, a))).toBe('c')
  })
  it('of the last pane leaves nothing, and of one that is not there changes nothing', () => {
    expect(close(alone(a), a)).toBeNull()
    expect(close(three, e)).toEqual(three)
  })
})

describe('put', () => {
  it('takes the place of a pane, or trades places with one that is there', () => {
    expect([names(put(three, b, d)), at(put(three, b, d))]).toEqual(['adc', 'd'])
    expect([names(put(three, a, c)), at(put(three, a, c))]).toEqual(['cba', 'c'])
  })
})

describe('resize', () => {
  it('moves one edge, and never closes a pane', () => {
    expect(edges(three.tree).map((x) => [x.path, x.dir])).toEqual([['', 'row'], ['1', 'column']])
    const wide = resize(three, '', 0.7)
    expect(boxOf(wide.tree, a).w).toBe(0.7)
    expect(boxOf(resize(wide, '1', 0.25).tree, c)).toEqual({ x: 0.7, y: 0.25, w: expect.closeTo(0.3), h: 0.75 })
    expect(boxOf(resize(three, '', -3).tree, a).w).toBe(0.15)
    expect(boxOf(resize(three, '', 3).tree, a).w).toBe(0.85)
  })
  it('by key moves the nearest edge that way', () => {
    expect(boxOf(nudge(three, 'up').tree, c).h).toBeCloseTo(0.55)
    expect(boxOf(nudge(three, 'left').tree, a).w).toBeCloseTo(0.45)
    expect(nudge({ ...three, at: a }, 'up')).toEqual({ ...three, at: a })
  })
})

describe('toward', () => {
  const go = (l: Layout, from: typeof a, side: Side) => {
    const found = toward({ ...l, at: from }, side)
    return found && chat(found)
  }
  it('finds the pane at a side, and nothing past the end', () => {
    expect([go(three, a, 'right'), go(three, c, 'left'), go(three, b, 'down'), go(three, c, 'up')]).toEqual(['c', 'a', 'c', 'b'])
    expect([go(three, a, 'left'), go(three, a, 'up'), go(three, b, 'up'), go(three, c, 'right')]).toEqual([null, null, null, null])
    expect([go(four, d, 'right'), go(four, b, 'left'), go(four, a, 'down')]).toEqual(['c', 'a', 'd'])
  })
})

describe('what is remembered', () => {
  const two = split1(alone(d), d, 'right', e)
  it('has each chat once, and no pane alone', () => {
    expect(kept([three, two], three, null)).toEqual([two])
    expect(kept([two], alone(a), split1(alone(a), a, 'right', d)).map(names)).toEqual(['ad'])
    expect(kept([three], two, two).map(names)).toEqual(['de', 'abc'])
  })
  it('loses the chats that are gone', () => {
    expect(living([three, two], new Set(['a', 'c', 'd'])).map(names)).toEqual(['ac'])
    expect(living([three], new Set())).toEqual([])
  })
  it('survives being written down', () => {
    expect(JSON.parse(JSON.stringify(four))).toEqual(four)
    expect(idOf(a)).toBe('chat:a')
  })
})

describe('a pane of a file', () => {
  const file = filePane('/app', '/app/notes.md')
  const beside = split1(alone(a), a, 'right', file)
  it('is named by its path, so that a file is never in two panes', () => {
    expect([names(beside), at(beside)]).toEqual(['a/app/notes.md', '/app/notes.md'])
    expect(names(put(beside, beside.at, filePane('/', '/app/notes.md')))).toBe('a/app/notes.md')
  })
  it('stays while a chat is beside it, also after a restart', () => {
    const two = split1(beside, a, 'down', b)
    expect(kept([], null, two)).toEqual([two])
    expect(names(living([two], new Set(['b']))[0]!)).toBe('b/app/notes.md')
    expect(living([JSON.parse(JSON.stringify(beside)) as Layout], new Set(['a']))).toEqual([beside])
  })
  it('alone is no layout, as nothing would lead back to it', () => {
    expect(living([beside], new Set())).toEqual([])
    expect(kept([beside], beside, close(beside, a))).toEqual([])
    // The chat that moves to other panes takes its layout with it.
    expect(kept([beside], null, split1(alone(b), b, 'right', a)).map(names)).toEqual(['ba'])
  })
})

describe('web pages', () => {
  it('are not remembered, but what was beside them is', () => {
    const w = browserPane('w')
    expect(withoutPages([split1(alone(a), a, 'right', w)])).toEqual([])
    expect(names(withoutPages([split1(split1(alone(a), a, 'right', w), w, 'down', b)])[0]!)).toBe('ab')
  })
})
