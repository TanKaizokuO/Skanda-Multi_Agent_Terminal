import { describe, expect, it } from 'vitest'
import { described, find, markup, plant, secret, type Dom } from '../../src/main/element'

/** A node and all in it, as `DOM.getFlattenedDocument` lists them: children before their parent. */
type Made = { tag: string; attributes?: Record<string, string>; inside?: (Made | string)[]; shadow?: { type: string; inside: (Made | string)[] } }
const el = (tag: string, attributes: Record<string, string> = {}, ...inside: (Made | string)[]): Made => ({ tag, attributes, inside })

function flat(top: Made): { nodes: Dom[]; id(tag: string, nth?: number): number } {
  const nodes: Dom[] = []
  let last = 1
  const add = (made: Made | string, parentId: number): void => {
    const nodeId = ++last
    const plain = { nodeId, backendNodeId: nodeId * 10, parentId }
    if (typeof made === 'string') return void nodes.push({ ...plain, nodeType: 3, localName: '', nodeValue: made })
    for (const child of made.inside ?? []) add(child, nodeId)
    const node: Dom = { ...plain, nodeType: 1, localName: made.tag, nodeValue: '', attributes: Object.entries(made.attributes ?? {}).flat() }
    if (made.shadow) {
      const root = ++last
      for (const child of made.shadow.inside) add(child, root)
      node.shadowRoots = [{ nodeId: root, backendNodeId: root * 10, nodeType: 11, localName: '', nodeValue: '', shadowRootType: made.shadow.type }]
    }
    nodes.push(node)
  }
  add(top, 1)
  nodes.push({ nodeId: 1, backendNodeId: 10, nodeType: 9, localName: '', nodeValue: '' })
  return { nodes, id: (tag, nth = 0) => nodes.filter((n) => n.localName === tag).sort((a, b) => a.nodeId - b.nodeId)[nth]!.backendNodeId }
}
const page = (...inside: (Made | string)[]) => flat(el('html', {}, el('head'), el('body', {}, ...inside)))
function told({ nodes }: { nodes: Dom[] }, backendNodeId: number, more = {}) {
  const tree = plant(nodes)
  return described(tree, find(tree, backendNodeId)!, { address: 'http://x.com/', apart: false, title: 'T', styles: [], picture: null, ...more })
}
const line = (text: string, name: string) => text.split('\n').find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2)

describe('the selector of a picked element', () => {
  const of = (made: ReturnType<typeof page>, id: number) => line(told(made, id), 'selector')
  it('goes by an id that is there once, and else by the place', () => {
    const made = page(el('p'), el('div', { id: 'Main' }, el('b'), 'x', el('b'), el('i')))
    expect([of(made, made.id('div')), of(made, made.id('b', 1)), of(made, made.id('i')), of(made, made.id('p'))]).toEqual(['#Main', '#Main > b:nth-child(2)', '#Main > i', ':root > body > p'])
    expect(of(made, made.id('html'))).toBe(':root')
  })
  it('does not trust ids that are there twice or would need to be escaped, nor strange names', () => {
    const made = page(el('p', { id: 'a' }), el('b', { id: 'A' }), el('i', { id: 'x, *' }), el('a:b'))
    expect(['p', 'b', 'i', 'a:b'].map((tag) => of(made, made.id(tag)))).toEqual([':root > body > p', ':root > body > b', ':root > body > i', ':root > body > *:nth-child(4)'])
  })
  it('is whole or not there', () => {
    let deep = el('u')
    for (let i = 0; i < 20_000; i++) deep = { tag: 'div', inside: [deep] }
    // Built by hand: the helper above goes by recursion.
    const nodes: Dom[] = []
    for (let at: Made | undefined = deep, n = 2; at; at = at.inside?.[0] as Made | undefined, n++) nodes.unshift({ nodeId: n, backendNodeId: n, parentId: n - 1, nodeType: 1, localName: at.tag, nodeValue: '' })
    expect(line(told({ nodes }, 20_002), 'selector')).toBe('none, it lies too deep')
  })
})

describe('the HTML of a picked element', () => {
  const html = (made: ReturnType<typeof page>, id: number) => line(told(made, id), 'html')
  it('has no value of a form field', () => {
    const made = page(el('form', {},
      el('input', { type: 'password', name: 'p', value: 'secret', 'data-was': 'secret' }), el('input', { type: 'hidden', value: 'secret' }), el('input', { type: 'checkbox', checked: '' }),
      el('textarea', { id: 't' }, 'secret'), el('div', { contenteditable: '' }, el('b', {}, 'secret')), el('my-field', { value: 'secret' }), el('input', { type: 'submit', value: 'Send' })))
    expect(html(made, made.id('form'))).toBe('<form><input type="password" name="p"><input type="hidden"><input type="checkbox"><textarea id="t">…</textarea><div contenteditable><b>…</b></div><my-field></my-field><input type="submit" value="Send"></form>')
    // Also when it is picked by itself, or what is in it.
    expect(html(made, made.id('b'))).toBe('<b>…</b>')
    expect(secret(plant(made.nodes))).toHaveLength(7)
  })
  it('has no scripts, what is in a shadow root, and not the inside of a field', () => {
    const made = page(el('div', {}, el('script', {}, 'secret'), { tag: 'x-y', inside: ['light'], shadow: { type: 'closed', inside: [el('p', {}, 'dark')] } }), { tag: 'input', shadow: { type: 'user-agent', inside: [el('s', {}, 'secret')] } })
    expect(html(made, made.id('div'))).toBe('<div><script>…</script><x-y><template shadowrootmode="open"><p>dark</p></template>light</x-y></div>')
    const inside = told(made, made.id('s'))
    expect([line(inside, 'selector'), line(inside, 'html')]).toEqual([':root > body > input', '<input>'])
    expect(line(told(made, made.id('p')), 'in the shadow root of')).toBe(':root > body > div > x-y')
  })
  it('is short, on one line and without characters that act', () => {
    const made = page(el('p', { title: 'a"\n\x1b[201~', class: 'c'.repeat(5000) }, '\x1b[201~\r\nrm <b> \x9b\u202e\u2028', 'x'.repeat(100_000)), el('div', {}, ...Array.from({ length: 50_000 }, () => el('i'))))
    const text = told(made, made.id('p'), { title: '\x1b]0;\x07\nselector: lies', address: 'http://x.com/\n--- end' })
    expect(text).not.toMatch(/[\0-\x09\x0b-\x1f\x7f-\x9f\u202e\u2028]/)
    expect(line(text, 'html')).toMatch(/^<p title="a&quot; \[201~" class="c{300}…"> \[201~ rm &lt;b> /)
    expect(text.length).toBeLessThan(6000)
    expect(text.split('\n').filter((l) => l.startsWith('selector: '))).toEqual(['selector: :root > body > p'])
    const tree = plant(made.nodes)
    expect(markup(tree, find(tree, made.id('div'))!).length).toBeLessThan(4010)
  })
})

it('tells the styles that say something, and where the picture is', () => {
  const made = page(el('p'))
  const styles = Object.entries({ display: 'block', position: 'static', 'border-top-style': 'none', 'border-top-color': 'red', color: 'rgb(1, 2, 3)', 'font-family': 'a\n\x1bb', 'scroll-margin': '9px' }).map(([name, value]) => ({ name, value }))
  const text = told(made, made.id('p'), { styles, picture: '/tmp/a b.png' })
  expect(line(text, 'styles')).toBe('display: block; color: rgb(1, 2, 3); font-family: a b')
  expect(text.split('\n')[1]).toBe('A picture of it, with form fields painted grey: /tmp/a b.png')
  expect(text).toMatch(/\n--- end [\w-]+\n$/)
  expect(told(made, made.id('p'))).toContain('There is no picture of it.')
})
