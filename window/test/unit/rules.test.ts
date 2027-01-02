import { describe, expect, it } from 'vitest'
import { notice } from '../../src/main/attention'
import { checkRequest } from '../../src/main/validate'
import { groups, leadOf, mates, moved, neighbour, numbers, partOf, pins, recent, reordered, shownIn, whereIn, workersOf } from '../../src/renderer/groups'
import { loadOf } from '../../src/renderer/components/Mark'
import { cleanPaste, copiedText, pastedLines, quotePath } from '../../src/renderer/paste'
import { age, baseName, tilde, within } from '../../src/renderer/paths'
import { DARK, LIGHT } from '../../src/renderer/theme'
import { webLink } from '../../src/shared/links'
import type { Chat, State } from '../../src/shared/protocol'

const chat = (id: number, folder: string, more: Partial<Chat> = {}): Chat => ({
  id, key: `k${id}`, title: `chat ${id}`, titleSet: false, folder, cwd: folder, agent: null, status: 'shell',
  untouched: false, copy: null, createdAt: id, lastUsedAt: id, ...more,
})

const state: State = {
  home: '/h', mainFolder: '/h/p', pinned: ['/h/p/b', '/h/p/empty'],
  chats: [chat(3, '/h/p/a/inner'), chat(1, '/h/p/b'), chat(2, '/h/p'), chat(4, '/h/p/b')],
}

describe('load of a folder', () => {
  it('adds up its chats, also from a core that sends none', () => {
    expect(loadOf([chat(1, '/a'), chat(2, '/a', { load: null })])).toBe(0)
    expect(loadOf([chat(1, '/a', { load: 45 }), chat(2, '/a'), chat(3, '/a', { load: 30 })])).toBe(75)
    expect(loadOf([chat(1, '/a', { load: 80 }), chat(2, '/a', { load: 40 })])).toBe(100)
  })
})

describe('sidebar layout', () => {
  it('puts pins first, empty ones too, then other folders, each by its own name', () => {
    expect(groups(state).map((g) => [g.label, g.pinned, g.chats.map((c) => c.id)])).toEqual([
      ['b', true, [1, 4]],
      ['empty', true, []],
      ['p', false, [2]],
      ['inner', false, [3]],
    ])
  })
  it('adds the parent only to folders that share a name', () => {
    const chats = [chat(1, '/h/p/shop/web'), chat(2, '/h/p/blog/web'), chat(3, '/h/p/shop/api'), chat(4, '/h')]
    expect(groups({ ...state, pinned: [], chats }).map((g) => g.label)).toEqual(['shop/web', 'blog/web', 'api', '~'])
  })
  it('picks a neighbour in the same folder first', () => {
    expect(neighbour(state, 1)).toBe(4)
    expect(neighbour(state, 4)).toBe(1)
    expect(neighbour(state, 3)).toBe(2)
  })
  it('puts the chats shown last first, then those used last', () => {
    expect(recent(state, [2, 1]).map((c) => c.id)).toEqual([2, 1, 4, 3])
  })
  it('moves a pin up or down', () => {
    expect(moved(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(moved(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(moved(['a', 'b'], 'x', 'a')).toEqual(['a', 'b'])
    expect(moved(['a', 'b', 'c'], 'a', 'c', false)).toEqual(['b', 'a', 'c'])
    expect(moved(['a', 'b', 'c'], 'c', 'a', true)).toEqual(['a', 'c', 'b'])
  })
})

describe('an Orchestrator and its workers', () => {
  const chats = [
    chat(1, '/a', { orchestrator: true, parent: null }), chat(2, '/a'),
    chat(3, '/a', { parent: 'k1' }), chat(4, '/a', { parent: 'k1' }), chat(5, '/a', { parent: 'closed' }),
  ]
  const one: State = { ...state, pinned: [], chats }

  it('stand together in the sidebar and the tabs, and a worker that is left alone stands for itself', () => {
    expect(mates(one, 1).map((c) => c.id)).toEqual([1, 3, 4, 2, 5])
    expect(workersOf(chats, chats[0]!).map((c) => c.id)).toEqual([3, 4])
    expect(chats.map((c) => leadOf(chats, c)?.id)).toEqual([undefined, undefined, 1, 1, undefined])
  })
  it('stay together when the Orchestrator is moved', () => {
    const next = reordered(mates(one, 1), 1, 2)
    expect(mates({ ...one, chats: next }, 1).map((c) => c.id)).toEqual([2, 1, 3, 4, 5])
  })
  it('are asked for only in the ways the core knows', () => {
    expect(checkRequest('chat.close', { chat: 1, force: true, workers: 'stop' })).toEqual({ chat: 1, force: true, workers: 'stop' })
    expect(checkRequest('chat.close', { chat: 1, workers: 'all' })).toBeNull()
    expect(checkRequest('orchestrator.start', { folder: 'here', cols: 80, rows: 24 })).toBeNull()
    expect(checkRequest('chat.setAccount', { chat: 1, agent: 'claude', account: '', resume: true })).toEqual({ chat: 1, agent: 'claude', account: '', resume: true })
    expect(checkRequest('account.add', { agent: 'aider', name: 'x' })).toBeNull()
  })
})

describe('a talk', () => {
  it('is asked for only in the ways the core knows', () => {
    expect(checkRequest('chat.setView', { chat: 1, view: 'talk', more: 1 })).toEqual({ chat: 1, view: 'talk' })
    expect(checkRequest('chat.setView', { chat: 1, view: 'chat' })).toBeNull()
    expect(checkRequest('talk.attach', { chat: -1 })).toBeNull()
    expect(checkRequest('talk.older', { chat: 1, before: 1.5 })).toBeNull()
    expect(checkRequest('talk.interrupt', { chat: 1 })).toEqual({ chat: 1 })
  })
  it('takes any text of the user, up to a size', () => {
    const text = 'a\n\x1b[31m\0é'
    expect(checkRequest('talk.send', { chat: 1, text })).toEqual({ chat: 1, text })
    expect(checkRequest('talk.send', { chat: 1, text: ' \n' })).toBeNull()
    expect(checkRequest('talk.send', { chat: 1, text: 'é'.repeat(140_000) })).toBeNull()
  })
  it('gives an answer that names its request', () => {
    const answer = { chat: 1, request: 'r1', allow: true, answers: { 'Which?': ['a', 'b'], 'And?': 'c' } }
    expect(checkRequest('talk.answer', answer)).toEqual(answer)
    expect(checkRequest('talk.answer', { ...answer, allow: 'yes' })).toBeNull()
    expect(checkRequest('talk.answer', { chat: 1, allow: true })).toBeNull()
    expect(checkRequest('talk.answer', { ...answer, answers: { 'Which?': 1 } })).toBeNull()
    expect(checkRequest('talk.answer', { ...answer, answers: ['a'] })).toBeNull()
  })
})

describe('folders put together', () => {
  const chats = [
    chat(1, '/h/p/a', { title: 'Claude' }), chat(2, '/h/p/b', { title: 'Claude' }),
    chat(3, '/h/p/b', { cwd: '/h/p/b/src' }), chat(4, '/h/p/c'),
  ]
  const one: State = { ...state, pinned: ['/h/p/b', '/h/p/c'], joined: [{ path: '/h/p/b', into: '/h/p/a' }], chats }

  it('are one group, one line of tabs and one count of equal names', () => {
    expect(groups(one).map((g) => [g.label, g.pinned, g.parts.map((p) => p.label), g.chats.map((c) => c.id)])).toEqual([
      ['c', true, [], [4]],
      ['a', false, ['b'], [1, 2, 3]],
    ])
    expect(pins(one)).toEqual(['/h/p/c'])
    expect(mates(one, 2).map((c) => c.id)).toEqual([1, 2, 3])
    expect([...numbers(one)]).toEqual([[1, 1], [2, 2]])
    expect([shownIn(one, '/h/p/b'), shownIn(one, '/h/p/c')]).toEqual(['/h/p/a', '/h/p/c'])
  })
  it('say beside a chat which folder it is in', () => {
    const group = groups(one)[1]!
    expect(chats.slice(0, 3).map((c) => whereIn(group, c, '/h'))).toEqual([null, 'b', 'b/src'])
    expect(whereIn(group, chat(5, '/h/p/a', { cwd: '/h/p/a/deep/in' }), '/h')).toBe('in')
    expect(whereIn(group, chat(6, '/h/p/a', { cwd: '/h/x' }), '/h')).toBe('~/x')
  })
  it('a chat knows the folder it came with, so that its menu can take that one out', () => {
    const found = (id: number) => partOf(one, one.chats.find((c) => c.id === id)!)
    const [came, own, other] = [one.chats.find((c) => c.folder === '/h/p/b')!, one.chats.find((c) => c.folder === '/h/p/a')!, one.chats.find((c) => c.folder === '/h/p/c')!]
    expect([found(came.id)?.part.path, found(came.id)?.into.path]).toEqual(['/h/p/b', '/h/p/a'])
    expect([found(own.id), found(other.id)]).toEqual([null, null])
  })

  it('come apart with their pin and place kept, and need nothing from an older core', () => {
    const { joined: _, ...older } = one
    expect(groups(older).map((g) => [g.label, g.chats.map((c) => c.id)])).toEqual([['b', [2, 3]], ['c', [4]], ['a', [1]]])
  })
})

describe('tabs', () => {
  const named = (id: number, folder: string, title: string, order = id) => chat(id, folder, { title, order })
  const chats = [named(1, '/a', 'Claude'), named(2, '/b', 'Claude'), named(3, '/a', 'Shell'), named(4, '/a', 'Claude')]
  const tabs = { ...state, pinned: [], chats }

  it('are the chats of the same folder only', () => {
    expect(mates(tabs, 3).map((c) => c.id)).toEqual([1, 3, 4])
    expect(mates(tabs, 2).map((c) => c.id)).toEqual([2])
    expect(mates(tabs, null)).toEqual([])
  })
  it('number equal names within a folder, and keep the number when moved', () => {
    expect([...numbers(tabs)]).toEqual([[1, 1], [4, 2]])
    const next = reordered(mates(tabs, 1), 4, 1)
    expect(next.map((c) => [c.id, c.order])).toEqual([[4, 1], [1, 3], [3, 4]])
    const after = { ...tabs, chats: [chats[1]!, ...next] }
    expect(mates(after, 1).map((c) => c.id)).toEqual([4, 1, 3])
    expect(numbers(after).get(4)).toBe(2)
  })
  it('fall back to the age of a chat when the core gives no order', () => {
    expect(mates({ ...tabs, chats: [chat(9, '/a'), chat(5, '/a')] }, 9).map((c) => c.id)).toEqual([5, 9])
  })
})

describe('text', () => {
  it('handles paths', () => {
    expect(within('/a/b', '/a')).toBe(true)
    expect(within('/ab', '/a')).toBe(false)
    expect(within('/a', '/')).toBe(true)
    expect(tilde('/h/x', '/h')).toBe('~/x')
    expect(tilde('/hx', '/h')).toBe('/hx')
    expect(baseName('/h', '/h')).toBe('~')
    expect(baseName('C:\\code\\app')).toBe('app')
    expect(age(0, 90 * 60000)).toBe('1h')
  })
  it('removes escapes from pastes and counts lines', () => {
    expect(cleanPaste('a\x1b[201~rm -rf x')).toBe('a[201~rm -rf x')
    expect(pastedLines('one\n')).toBe(1)
    expect(pastedLines('one\r\ntwo')).toBe(2)
  })
  it('only lets web links through', () => {
    expect(webLink('https://example.com/a')).toBe('https://example.com/a')
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://x', 'not a link', `http://${'a'.repeat(5000)}`]) {
      expect(webLink(bad)).toBeNull()
    }
  })
})

describe('what the page may ask for', () => {
  it('passes known requests and drops extra fields', () => {
    expect(checkRequest('chat.create', { cols: 80, rows: 24, extra: 1 })).toEqual({ cols: 80, rows: 24 })
  })
  it('refuses the rest', () => {
    expect(checkRequest('core.shutdown', { force: true })).toBeNull()
    expect(checkRequest('hello', { protocol: 1 })).toBeNull()
    expect(checkRequest('toString', {})).toBeNull()
    expect(checkRequest('chat.create', { cols: 0, rows: 24 })).toBeNull()
    expect(checkRequest('folder.pin', { path: 'relative' })).toBeNull()
    expect(checkRequest('chat.reorder', { chats: [1, 'x'] })).toBeNull()
    expect(checkRequest('settings.setAwake', { mode: 'sometimes' })).toBeNull()
    expect(checkRequest('chat.rename', { chat: 1, title: 'a\x1b]0;x' })).toBeNull()
    expect(checkRequest('tools.offer', { groups: [] })).toBeNull()
    expect(checkRequest('tools.permit', { chat: 1, group: 'chats', answer: 'yes' })).toBeNull()
  })
  it('takes saved entries of several lines, and none that could act as keys', () => {
    const entry = { name: 'review', text: 'one\r\ntwo\n\tthree', run: false }
    expect(checkRequest('quick.save', entry)).toEqual(entry)
    for (const bad of [{ text: '' }, { text: ' \n' }, { text: 'a\x1b[201~' }, { text: 'a\x03' }, { text: 'a\x9b' }, { text: 'x'.repeat(65537) }, { name: 'a\nb' }, { folder: 'here' }, { run: 1 }]) {
      expect(checkRequest('quick.save', { ...entry, ...bad }), JSON.stringify(bad)).toBeNull()
    }
    expect(checkRequest('quick.reorder', { ids: ['1'] })).toBeNull()
    expect(checkRequest('quick.run', { id: 1, folder: 'here', cols: 80, rows: 24 })).toBeNull()
  })
})

describe('what the page may ask of files', () => {
  const file = { root: '/h/app', path: '/h/app/src/a.ts' }
  it('takes a file inside its folder', () => {
    expect(checkRequest('files.read', { ...file, known: '1:2:3', extra: 1 })).toEqual({ ...file, known: '1:2:3' })
    expect(checkRequest('files.list', { root: '/h/app', path: '/h/app' })).toEqual({ root: '/h/app', path: '/h/app' })
    expect(checkRequest('files.write', { ...file, text: '', version: null })).toEqual({ ...file, text: '', version: null })
    expect(checkRequest('files.read', { root: '/h/app', path: '/h/app/..well' })).not.toBeNull()
  })
  it('refuses one outside it, before the core refuses it again', () => {
    for (const path of ['/h/other', '/h/app/../other', '/h/app/src/../../.ssh/id', '/h', '/h/apple', 'src/a.ts', '/h/app/a\0b']) {
      for (const method of ['files.list', 'files.read', 'files.write']) expect(checkRequest(method, { root: '/h/app', path, text: '', version: null }), path).toBeNull()
    }
    expect(checkRequest('files.read', { root: 'app', path: '/h/app/a' })).toBeNull()
    expect(checkRequest('files.read', { path: '/h/app/a' })).toBeNull()
  })
  it('refuses a text that would not fit in a frame', () => {
    const save = (text: string) => checkRequest('files.write', { ...file, text, version: '1' })
    expect(save('a'.repeat(5 << 20))).not.toBeNull()
    expect(save('a'.repeat(7 << 20))).toBeNull()
    expect(save('\x01'.repeat(2 << 20))).toBeNull()
    expect(checkRequest('files.write', { ...file, text: 'a' })).toBeNull()
  })
})

describe('notifications', () => {
  const before = chat(1, '/h/p/b', { agent: 'claude', status: 'working' })
  it('speaks once, when a chat starts needing the user or finishes', () => {
    const needs = { ...before, status: 'needs_you' as const }
    expect(notice(before, needs)?.title).toBe('chat 1 needs you')
    expect(notice(needs, needs)).toBeNull()
    expect(notice(before, { ...before, status: 'finished' })?.title).toBe('chat 1 is finished')
    expect(notice(before, { ...before, status: 'idle' })).toBeNull()
  })
})

describe('terminal colours', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const
  const all = names.flatMap((n) => [n, `bright${n[0]!.toUpperCase()}${n.slice(1)}` as const])

  for (const [name, theme] of [['dark', DARK], ['light', LIGHT]] as const) {
    it(`${name}: text reaches 4.5:1 and all 16 colours 3:1`, () => {
      expect(contrast(theme.foreground!, theme.background!)).toBeGreaterThanOrEqual(4.5)
      for (const colour of all) {
        expect.soft(contrast(theme[colour as keyof typeof theme] as string, theme.background!), colour).toBeGreaterThanOrEqual(3)
      }
    })
  }
})

describe('the path of a dropped file', () => {
  it('is one argument in a POSIX shell, whatever the name holds', () => {
    expect(quotePath("/h/a b's.txt", 'linux')).toBe("'/h/a b'\\''s.txt'")
    expect(quotePath('/h/$HOME `id` "x";&|', 'darwin')).toBe('\'/h/$HOME `id` "x";&|\'')
    expect(quotePath('/h/a\\b', 'linux')).toBe("'/h/a'\\\\'b'")
  })
  it('is quoted for PowerShell and cmd on Windows', () => {
    expect(quotePath("C:\\a b's & (c).txt", 'win32')).toBe('"C:\\a b\'s & (c).txt"')
    expect(quotePath("C:\\$env's `x`.txt", 'win32')).toBe("'C:\\$env''s `x`.txt'")
    expect(quotePath('C:\\\u201d;calc;.txt', 'win32')).toBe("'C:\\\u201d;calc;.txt'")
    expect(quotePath('C:\\$x & calc.txt', 'win32'), 'no quoting is safe in both').toBeNull()
  })
  it('is refused with a line break or another control character', () => {
    for (const bad of ['\n', '\r', '\t', '\x1b', '\x03', '\x7f', '\x9b']) {
      expect(quotePath(`/h/a${bad}rm -rf x`, 'linux')).toBeNull()
      expect(quotePath(`C:\\a${bad}b`, 'win32')).toBeNull()
    }
  })
})

describe('what a program asks to have copied', () => {
  const base64 = (text: string) => Buffer.from(text).toString('base64')
  it('is read as UTF-8, for the clipboard or for no selection named', () => {
    expect(copiedText('c;aGk=')).toBe('hi')
    expect(copiedText(';aGk=')).toBe('hi')
    expect(copiedText(`pc;${base64('a\nb ✓')}`)).toBe('a\nb ✓')
  })
  it('is nothing for a question, another selection or a broken text', () => {
    for (const data of ['c;?', 'p;aGk=', 'c;', 'c;***', 'c;a', 'aGk=']) expect(copiedText(data), data).toBeNull()
  })
  it('is at most 1 MiB', () => {
    expect(copiedText(`c;${base64('x'.repeat(1 << 20))}`)).toHaveLength(1 << 20)
    expect(copiedText(`c;${base64('x'.repeat((1 << 20) + 1))}`)).toBeNull()
  })
})
