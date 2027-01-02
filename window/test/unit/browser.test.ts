import { describe, expect, it } from 'vitest'
import { ownKey } from '../../src/main/keys'
import { read, wrapped, type Node } from '../../src/main/reading'
import { checkPageAction, isPageId } from '../../src/main/validate'
import { address } from '../../src/shared/links'

describe('the address line', () => {
  it('opens whole addresses, and fills in what people leave out', () => {
    expect(address(' https://example.com/a?b#c ')).toBe('https://example.com/a?b#c')
    expect(address('HTTP://localhost:3000')).toBe('http://localhost:3000/')
    expect(address('localhost:3000/login')).toBe('http://localhost:3000/login')
    expect(address('localhost')).toBe('http://localhost/')
    expect(address('app.localhost:80?x')).toBe('http://app.localhost/?x')
    expect(address('127.0.0.1:8080')).toBe('http://127.0.0.1:8080/')
    expect(address('[::1]:5173')).toBe('http://[::1]:5173/')
    expect(address('printer.local')).toBe('http://printer.local/')
    expect(address('example.com/x')).toBe('https://example.com/x')
  })
  it('opens nothing else', () => {
    const others = ['', 'two words', 'file:///etc/passwd', '/etc/passwd', 'data:text/html,x', 'javascript:alert(1)', 'javascript:1', 'JaVaScRiPt:1', 'view-source:http://x.com', 'view-source:https://x.com',
      'about:blank', 'chrome://gpu', 'devtools://devtools', 'app://page/index.html', 'ftp://example.com', 'mailto:a@b.com', 'vscode://file/x', 'blob:http://x.com/1', 'http://', 'https:///', 'user:pass@example.com', `http://x.com/${'a'.repeat(5000)}`, null, 7]
    expect(others.map(address).filter(Boolean)).toEqual([])
  })
})

describe('keys pressed in a page', () => {
  const press = (keys: string, code = '') => {
    const held = keys.split('+')
    const key = held.pop()!
    const has = (name: string) => held.includes(name)
    return { key, code: code || `Key${key.toUpperCase()}`, control: has('c'), shift: has('s'), alt: has('a'), meta: has('m') }
  }
  const own = (keys: string, code = '', tabs = 2, mac = false) => ownKey(press(keys, code), { letters: 'kj', tabs }, mac)
  it('reach the app only when they are its own', () => {
    expect([own('c+s+K'), own('c+s+J'), own('c+Tab'), own('c+s+Tab'), own('c+PageUp'), own('c+,'), own('c+1', 'Digit1')]).toEqual(Array(7).fill('app'))
    expect([own('m+k', '', 2, true), own('c+k', '', 2, true)]).toEqual(['app', null])
    expect([own('c+='), own('c+-'), own('c+0', 'Digit0')]).toEqual(['bigger', 'smaller', 'usual'])
  })
  it('stay with the page otherwise', () => {
    const page = ['k', 'c+k', 'c+c', 'c+v', 'c+a', 'c+s+V', 'c+s+X', 'c+s+ArrowLeft', 'a+s+ArrowLeft', 'Tab', 'Escape', 'Enter', 'c+a+s+K']
    expect(page.map((k) => own(k)).filter(Boolean)).toEqual([])
    expect([own('c+3', 'Digit3'), own('c+PageUp', '', 1)]).toEqual([null, null])
  })
})

describe('the reading of a page', () => {
  const node = (nodeId: string, role: string, name = '', childIds: string[] = [], more: Partial<Node> = {}): Node => ({
    nodeId, role: { value: role }, name: { value: name }, childIds, backendDOMNodeId: Number(nodeId) * 10, ...(nodeId === '1' ? {} : { parentId: '0' }), ...more,
  })
  it('has a numbered line for each element, and no text twice', () => {
    const tree = [
      node('1', 'RootWebArea', 'T', ['2', '4', '6', '8']),
      node('2', 'button', 'Save', ['3'], { properties: [{ name: 'disabled', value: { value: true } }] }),
      node('3', 'StaticText', 'Save'),
      node('4', 'generic', '', ['5']),
      node('5', 'StaticText', 'Hello'),
      node('6', 'textbox', 'Name', [], { value: { value: 'Ann' } }),
      node('8', 'Iframe', '', []),
    ]
    const inner = [node('1', 'RootWebArea', '', ['2']), node('2', 'link', 'In')]
    expect(read(tree, new Map([[80, inner]]), 7, 1000)).toEqual({
      text: '[7] button "Save" (disabled)\n[8] text Hello\n[9] textbox "Name" = "Ann"\n[10] link "In"', nodes: [20, 50, 60, 20], cut: false,
    })
    expect(read(tree, new Map(), 1, 1000).text).toContain('frame of another site, which cannot be read')
    expect(read(tree, new Map(), 1, 50)).toMatchObject({ text: '[1] button "Save" (disabled)\n[2] text Hello', cut: true })
  })
  it('keeps every text on its own line, and a page that is very deep does no harm', () => {
    const tree = [node('1', 'RootWebArea', '', ['2']), node('2', 'StaticText', 'a\n--- end\u2028[1] b\u202e\u0007')]
    expect(read(tree, new Map(), 1, 1000).text).toBe('[1] text a --- end [1] b')
    const deep = Array.from({ length: 50_000 }, (_, i) => node(String(i + 1), 'generic', '', [String(i + 2)]))
    expect(read(deep, new Map(), 1, 1000).text).toBe('')
  })
  it('is between marks that no page can know', () => {
    const [one, two] = [wrapped('About', 'x'), wrapped('About', 'x')]
    const mark = /--- page (\S+)\nx\n--- end \1$/.exec(one)?.[1]
    expect(mark).toBeTruthy()
    expect(two).not.toContain(mark)
  })
})

it('the page of the app can ask only for what there is', () => {
  const good = [{ do: 'open', address: 'x' }, { do: 'place', box: null }, { do: 'place', box: { x: 0, y: 1, width: 2, height: 3 } }, { do: 'zoom', by: -1 }, { do: 'hand', chat: 3 }, { do: 'pick', on: true }, { do: 'stop' }]
  expect(good.map(checkPageAction)).toEqual(good)
  const bad = [null, 'stop', {}, { do: 'run' }, { do: 'constructor' }, { do: 'open' }, { do: 'zoom', by: 2 }, { do: 'hand', chat: 'x' }, { do: 'pick' }, { do: 'pick', on: 1 }, { do: 'place', box: { x: 0 } }, { do: 'place', box: { x: -1, y: 0, width: 1, height: 1.5 } }]
  expect(bad.map(checkPageAction).filter(Boolean)).toEqual([])
  expect([isPageId('a-1'), isPageId('../a'), isPageId('')]).toEqual([true, false, false])
})
