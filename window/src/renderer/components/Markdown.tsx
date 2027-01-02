/**
 * Markdown as a page. It is built as elements from the parsed text, never as HTML:
 * what looks like HTML is shown as the text it is, and nothing is loaded.
 */
import { GFM, parser } from '@lezer/markdown'
import { lazy, Suspense, useMemo, type ReactNode } from 'react'

// Loaded with the first diagram.
const Block = lazy(() => import('./Diagram').then((all) => ({ default: all.Block })))

type Node = ReturnType<typeof markdown.parse>['topNode']

const markdown = parser.configure(GFM)
/** Deeper nesting than this is shown as text, as drawing it would not end well. */
const DEEPEST = 40
/** Parts of the syntax that say how to draw, and are not drawn themselves. */
const MARKS = new Set(['HeaderMark', 'QuoteMark', 'ListMark', 'EmphasisMark', 'CodeMark', 'LinkMark', 'StrikethroughMark', 'TableDelimiter', 'TaskMarker', 'LinkReference', 'LinkTitle', 'LinkLabel'])

const children = (node: Node): Node[] => {
  const all: Node[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) all.push(child)
  return all
}
const child = (node: Node, name: string): Node | undefined => children(node).find((c) => c.name === name)

/** A link goes out to the browser, and only a web link does. */
function link(url: string, body: ReactNode, key: number): ReactNode {
  if (!/^https?:\/\//i.test(url)) return <span className="nowhere" key={key} title={url}>{body}</span>
  return (
    <a
      key={key}
      href={url}
      title={url}
      onClick={(e) => {
        e.preventDefault()
        window.app.openLink(url)
      }}
      onAuxClick={(e) => e.preventDefault()}
    >
      {body}
    </a>
  )
}

function draw(source: string, whole = true): ReactNode {
  const tree = markdown.parse(source)
  const text = (node: Node) => source.slice(node.from, node.to)
  const targets = new Map<string, string>()
  for (const node of children(tree.topNode)) {
    if (node.name !== 'LinkReference') continue
    const [label, url] = [child(node, 'LinkLabel'), child(node, 'URL')]
    if (label && url) targets.set(text(label).toLowerCase(), text(url))
  }

  /** The text of a node from `from` to `to`, with what is marked in it drawn. */
  function inline(node: Node, depth: number, from = node.from, to = node.to): ReactNode[] {
    const out: ReactNode[] = []
    let at = from
    for (const part of children(node)) {
      if (part.to <= from || part.from >= to) continue
      if (part.from > at) out.push(source.slice(at, part.from))
      out.push(element(part, depth + 1))
      at = part.to
    }
    if (at < to) out.push(source.slice(at, to))
    return out
  }

  const blocks = (node: Node, depth: number) => children(node).map((part) => element(part, depth + 1))

  /** The cells of a row, also the empty ones, which the parser leaves out. */
  function cells(row: Node, depth: number, Cell: 'th' | 'td'): ReactNode {
    const all: (Node | null)[] = []
    let cell: Node | null = null
    for (const part of children(row)) {
      if (part.name === 'TableCell') cell = part
      else if (part.from > row.from) {
        all.push(cell)
        cell = null
      }
    }
    if (cell) all.push(cell)
    return <tr key={row.from}>{all.map((c, i) => <Cell key={i}>{c && inline(c, depth)}</Cell>)}</tr>
  }

  function element(node: Node, depth: number): ReactNode {
    const key = node.from
    const { name } = node
    if (depth > DEEPEST) return text(node)
    if (MARKS.has(name)) return null
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
    if (heading) {
      const H = `h${heading[1]}` as 'h1'
      return <H key={key}>{inline(node, depth)}</H>
    }
    switch (name) {
      case 'Paragraph':
        return <p key={key}>{inline(node, depth)}</p>
      case 'Blockquote':
        return <blockquote key={key}>{blocks(node, depth)}</blockquote>
      case 'BulletList':
        return <ul key={key}>{blocks(node, depth)}</ul>
      case 'OrderedList': {
        const first = children(node)[0]
        const mark = first && child(first, 'ListMark')
        return <ol key={key} start={mark ? parseInt(text(mark), 10) : 1}>{blocks(node, depth)}</ol>
      }
      case 'ListItem':
        return <li key={key}>{blocks(node, depth)}</li>
      case 'Task': {
        const mark = child(node, 'TaskMarker')
        return (
          <p key={key}>
            <input type="checkbox" disabled checked={!!mark && /x/i.test(text(mark))} /> {inline(node, depth)}
          </p>
        )
      }
      case 'FencedCode':
      case 'CodeBlock': {
        const code = children(node).filter((c) => c.name === 'CodeText').map(text).join('')
        const info = child(node, 'CodeInfo')
        const plain = (
          <pre key={key}>
            <code>{code}</code>
          </pre>
        )
        if (!whole || !info || !/^mermaid\b/i.test(text(info))) return plain
        return (
          <Suspense key={key} fallback={plain}>
            <Block source={code} />
          </Suspense>
        )
      }
      case 'HorizontalRule':
        return <hr key={key} />
      case 'Table':
        return (
          <table key={key}>
            <thead>{children(node).filter((c) => c.name === 'TableHeader').map((row) => cells(row, depth, 'th'))}</thead>
            <tbody>{children(node).filter((c) => c.name === 'TableRow').map((row) => cells(row, depth, 'td'))}</tbody>
          </table>
        )
      case 'Emphasis':
        return <em key={key}>{inline(node, depth)}</em>
      case 'StrongEmphasis':
        return <strong key={key}>{inline(node, depth)}</strong>
      case 'Strikethrough':
        return <del key={key}>{inline(node, depth)}</del>
      case 'InlineCode': {
        const marks = children(node).filter((c) => c.name === 'CodeMark')
        return <code key={key}>{source.slice(marks[0]?.to ?? node.from, marks.at(-1)?.from ?? node.to)}</code>
      }
      case 'Link': {
        // [body](url) or [body][label]: the body lies between the first two brackets.
        const [open, close] = children(node).filter((c) => c.name === 'LinkMark')
        const url = child(node, 'URL')
        const label = child(node, 'LinkLabel')
        const body = open && close ? inline(node, depth, open.to, close.from) : text(node)
        const named = label && text(label) !== '[]' ? text(label) : open && close ? `[${source.slice(open.to, close.from)}]` : ''
        const target = url ? text(url) : targets.get(named.toLowerCase())
        // Brackets that point nowhere are only brackets.
        return target === undefined ? text(node) : link(target, body, key)
      }
      case 'Image': {
        const [open, close] = children(node).filter((c) => c.name === 'LinkMark')
        const alt = open && close ? source.slice(open.to, close.from) : ''
        return <span className="image" key={key}>{alt ? `Image: ${alt}` : 'Image'}</span>
      }
      case 'Autolink': {
        const url = child(node, 'URL')
        return url ? link(text(url), text(url), key) : text(node)
      }
      case 'URL':
        return link(text(node).startsWith('www.') ? `https://${text(node)}` : text(node), text(node), key)
      case 'Escape':
        return text(node).slice(1)
      case 'Entity':
        // Only ever one entity, such as &amp;, which holds no elements.
        return new DOMParser().parseFromString(text(node), 'text/html').documentElement.textContent
      case 'HardBreak':
        return <br key={key} />
      case 'HTMLBlock':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
        return <pre className="raw" key={key}>{text(node)}</pre>
      default:
        // HTML in a line, and whatever else there is: as it was written.
        return text(node)
    }
  }

  return blocks(tree.topNode, 0)
}

/** A message in a conversation. Diagrams wait until it is `whole`, as half of one cannot be drawn. */
export function Message({ source, whole }: { source: string; whole: boolean }) {
  return useMemo(() => <div className="rendered">{draw(source, whole)}</div>, [source, whole])
}

export function Markdown({ source }: { source: string }) {
  const page = useMemo(() => draw(source), [source])
  return (
    <div className="rendered" tabIndex={0} role="document">
      {page}
    </div>
  )
}
