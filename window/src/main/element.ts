/** An element that the user picked in a web page, as text for an agent. All of it is the page's, and may be a trap. */
import { clean, wrapped } from './reading'

/** What is used of a node of `DOM.getFlattenedDocument`, which lists children before their parent. */
export type Dom = {
  nodeId: number
  backendNodeId: number
  parentId?: number
  nodeType: number
  localName: string
  nodeValue: string
  /** Name, value, name, value. */
  attributes?: string[]
  shadowRoots?: Root[]
  pseudoElements?: Root[]
  contentDocument?: Root
  /** Of a document. */
  documentURL?: string
}
/** Its children name it as their parent, but it has none itself. */
type Root = Omit<Dom, 'shadowRoots' | 'pseudoElements' | 'contentDocument'> & { shadowRootType?: string }

type Held = { root: Root; holder: Dom; frame: boolean }

export type Tree = {
  nodes: Map<number, Dom>
  children: Map<number, Dom[]>
  /** What holds a shadow root, a document in a frame or a part that only the style sheet makes. */
  holders: Map<number, Held>
  /** How often an id is there, without regard to case, as some pages compare them so. */
  ids: Map<string, number>
  /** Everything the user can write in that is not a form field. */
  editable: Set<number>
}

const MOST_HTML = 4000
const MOST_SELECTOR = 1000
const MOST_ATTRIBUTE = 300
/** Frames and shadow roots around an element. */
const MOST_AROUND = 8

/** Of a form field only this is told: a value can also be in attributes of the page's own. */
const OF_FIELD = new Set(['id', 'class', 'name', 'type', 'for', 'role', 'placeholder', 'aria-label', 'autocomplete', 'required', 'disabled', 'readonly', 'multiple', 'rows', 'cols', 'style'])
const BUTTONS = new Set(['button', 'submit', 'reset', 'image'])
const EMPTY = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
/** Long, and nothing of how it looks. */
const UNTOLD = new Set(['script', 'style', 'template', 'noscript'])

/** The styles that are told, unless they have one of the values that say nothing. */
const STYLES = ['display', 'position', 'width', 'height', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'border-top-width', 'border-top-style', 'border-top-color', 'border-top-left-radius', 'box-shadow', 'opacity', 'z-index', 'flex-direction', 'justify-content', 'align-items', 'gap', 'grid-template-columns']
const PLAIN = new Set(['', 'none', 'normal', 'auto', 'static', 'start', '0px', 'rgba(0, 0, 0, 0)'])

const attribute = (node: Dom, name: string): string | undefined => {
  const all = node.attributes ?? []
  for (let i = 0; i < all.length; i += 2) if (all[i] === name) return all[i + 1]
  return undefined
}
const isField = (node: Dom): boolean =>
  node.localName === 'textarea' || node.localName === 'select' || (node.localName === 'input' && !BUTTONS.has((attribute(node, 'type') ?? '').toLowerCase()))

export function plant(flat: Dom[]): Tree {
  const tree: Tree = { nodes: new Map(), children: new Map(), holders: new Map(), ids: new Map(), editable: new Set() }
  // Backwards, so that what holds a node is known before it.
  for (const node of flat.toReversed()) {
    tree.nodes.set(node.nodeId, node)
    const beside = tree.children.get(node.parentId ?? -1)
    if (beside) beside.push(node)
    else if (node.parentId !== undefined) tree.children.set(node.parentId, [node])
    for (const root of [...(node.shadowRoots ?? []), ...(node.pseudoElements ?? [])]) tree.holders.set(root.nodeId, { root, holder: node, frame: false })
    if (node.contentDocument) tree.holders.set(node.contentDocument.nodeId, { root: node.contentDocument, holder: node, frame: true })
    const id = attribute(node, 'id')?.toLowerCase()
    if (id) tree.ids.set(id, (tree.ids.get(id) ?? 0) + 1)
    const own = attribute(node, 'contenteditable')
    const around = tree.nodes.get(node.parentId ?? -1) ?? tree.holders.get(node.parentId ?? -1)?.holder
    if (own === undefined ? around && tree.editable.has(around.nodeId) : own.toLowerCase() !== 'false') tree.editable.add(node.nodeId)
  }
  for (const all of tree.children.values()) all.reverse()
  return tree
}

/** The element that was picked. A part that the browser draws, such as the inside of a field, stands for the whole. */
export function find({ nodes, holders }: Tree, backendNodeId: number): Dom | null {
  let found = [...nodes.values()].find((n) => n.backendNodeId === backendNodeId) ?? [...holders.values()].find(({ root }) => root.backendNodeId === backendNodeId)?.holder ?? null
  for (let at = found; at; ) {
    const parent = nodes.get(at.parentId ?? -1)
    const held = parent ? undefined : holders.get(at.parentId ?? -1)
    if (held?.root.shadowRootType === 'user-agent') found = held.holder
    at = parent ?? held?.holder ?? null
  }
  return found && found.nodeType !== 1 ? (nodes.get(found.parentId ?? -1) ?? null) : found
}

/** One that finds exactly this element in its document or shadow root, or null when it would be too long. */
function selector({ nodes, children, holders, ids }: Tree, node: Dom): string | null {
  const steps: string[] = []
  for (let at: Dom | undefined = node; at?.nodeType === 1; at = nodes.get(at.parentId ?? -1)) {
    const id = attribute(at, 'id')
    if (id && /^[a-z][\w-]*$/i.test(id) && ids.get(id.toLowerCase()) === 1) {
      steps.unshift(`#${id}`)
      break
    }
    const shadow = holders.get(at.parentId ?? -1)?.frame === false
    if (nodes.get(at.parentId ?? -1)?.nodeType !== 1 && !shadow) steps.unshift(':root')
    else {
      const beside = (children.get(at.parentId!) ?? []).filter((n) => n.nodeType === 1)
      const plain = /^[a-z][\w-]*$/i.test(at.localName)
      const alone = plain && beside.filter((n) => n.localName.toLowerCase() === at!.localName.toLowerCase()).length === 1
      steps.unshift(`${plain ? at.localName : '*'}${alone ? '' : `:nth-child(${beside.indexOf(at) + 1})`}`)
      if (shadow) steps.unshift(':host')
    }
    if (steps.length * 4 > MOST_SELECTOR) return null
  }
  const whole = steps.join(' > ')
  return whole.length > MOST_SELECTOR ? null : whole
}

/** Where the element is, from the outside in: the frames and shadow roots around it, and its own selector. `apart`: the tree is that of a frame of another site. */
function place(tree: Tree, node: Dom, apart: boolean): { lines: string[]; address: string | null } {
  const lines = [`selector: ${selector(tree, node) ?? 'none, it lies too deep'}`]
  let address: string | null = null
  for (let at: Dom | undefined = node; at; ) {
    const parent = tree.nodes.get(at.parentId ?? -1)
    const held: Held | undefined = parent ? undefined : tree.holders.get(at.parentId ?? -1)
    if (held) {
      if (held.frame) address ??= held.root.documentURL ?? null
      if (lines.length > MOST_AROUND) return { lines: ['in more frames or shadow roots than are told here', ...lines], address }
      lines.unshift(`in the ${held.frame ? 'frame' : 'shadow root of'}: ${selector(tree, held.holder) ?? 'one that lies too deep'}`)
    }
    if (apart && at.nodeType === 9) address ??= at.documentURL ?? null
    at = parent ?? held?.holder
  }
  return { lines, address }
}

/** The HTML of an element without what is in form fields, scripts and styles. */
export function markup(tree: Tree, node: Dom, most = MOST_HTML): string {
  const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  let html = ''
  // Not by recursion: a page decides how deep it is.
  const left: (Dom | string)[] = [node]
  for (let next = left.pop(); next !== undefined && html.length <= most; next = left.pop()) {
    if (typeof next === 'string') {
      html += next
      continue
    }
    const { nodeId, nodeType, localName: tag } = next
    const hidden = tree.editable.has(nodeId)
    if (nodeType === 3) html += hidden ? '…' : escaped(next.nodeValue.slice(0, most).replace(/\s+/g, ' '))
    if (nodeType !== 1) continue
    const field = isField(next)
    html += `<${tag}`
    const all = next.attributes ?? []
    for (let i = 0; i < all.length && html.length <= most; i += 2) {
      const name = all[i]!
      if (field ? !OF_FIELD.has(name) : name === 'srcdoc' || (name === 'value' && !['button', 'input', 'option'].includes(tag)) || name === 'selected') continue
      const value = clean(all[i + 1], MOST_ATTRIBUTE)
      html += ` ${name}${value && `="${escaped(value).replaceAll('"', '&quot;')}"`}`
    }
    html += '>'
    if (EMPTY.has(tag)) continue
    left.push(`</${tag}>`)
    if (tag === 'textarea' || UNTOLD.has(tag)) {
      if ((tree.children.get(nodeId) ?? []).length) html += '…'
      continue
    }
    for (const child of (tree.children.get(nodeId) ?? []).toReversed()) left.push(child)
    for (const root of next.shadowRoots ?? []) {
      if (root.shadowRootType === 'user-agent') continue
      left.push('</template>', ...(tree.children.get(root.nodeId) ?? []).toReversed(), '<template shadowrootmode="open">')
    }
  }
  return clean(html, most)
}

/** What a picture must not show: form fields, what the user can write in, and frames that cannot be looked into. */
export const secret = (tree: Tree): number[] =>
  [...tree.nodes.values()]
    .filter((n) => isField(n) || tree.editable.has(n.nodeId) || (['iframe', 'frame', 'object', 'embed', 'fencedframe'].includes(n.localName) && !n.contentDocument))
    .map((n) => n.backendNodeId)

/** The text for the agent. `address` and `title` are those of the page; an element in a frame has an address of its own. */
export function described(tree: Tree, node: Dom, { address, apart, title, styles, picture }: { address: string; apart: boolean; title: string; styles: { name: string; value: string }[]; picture: string | null }): string {
  const where = place(tree, node, apart)
  const look = new Map(styles.map((s) => [s.name, s.value]))
  const told = STYLES.filter((name) => !PLAIN.has(look.get(name) ?? '') && !(name.startsWith('border-top') && look.get('border-top-style') === 'none' && name !== 'border-top-left-radius'))
  const words = [
    `address: ${clean(address)}`,
    `title: ${clean(title, 200)}`,
    ...(where.address ? [`address of the frame: ${clean(where.address)}`] : []),
    ...where.lines,
    `styles: ${told.map((name) => `${name}: ${clean(look.get(name), 200)}`).join('; ')}`,
    `html: ${markup(tree, node)}`,
  ]
  const about = [
    'An element of a web page, picked in Skanda. What is in form fields is left out.',
    picture ? `A picture of it, with form fields painted grey: ${clean(picture, 4096)}\nWords in the picture come from the page too.` : 'There is no picture of it.',
  ]
  // The line break at the end keeps what the user adds apart.
  return `${wrapped(about.join('\n'), words.join('\n'))}\n`
}
