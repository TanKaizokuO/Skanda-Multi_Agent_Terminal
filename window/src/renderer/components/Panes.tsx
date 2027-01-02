import { useMemo, useRef, useState } from 'react'
import type { Chat } from '../../shared/protocol'
import { chatIn, closeChat, closePane, onScreen, paneItems, resizePanes, select, showBeside, terminals } from '../actions'
import { numbers } from '../groups'
import { useKey } from '../keys'
import { boxes, chatPane, edges, idOf, same, type Box, type Edge, type Layout, type Pane, type Side } from '../layout'
import { set, useView } from '../store'
import { Icon } from './Icon'
import { Mark, statusLabel, statusOf } from './Mark'

/** The chat being dragged, from its tab or its pane. */
export const drag: { chat: number | null } = { chat: null }

/** What is on screen, for drawing. */
export function useLayout(): Layout | null {
  const core = useView((v) => v.core)
  const current = useView((v) => v.current)
  const layouts = useView((v) => v.layouts)
  return useMemo(() => onScreen(), [core, current, layouts])
}

const percent = (part: number) => `${part * 100}%`
const room = ({ x, y, w, h }: Box) => ({ left: percent(x), top: percent(y), width: percent(w), height: percent(h) })

/** Where a dragged chat would go: beside a pane near its edges, in its place in the middle. */
type Drop = { pane: Pane; side: Side | null; box: Box }

function dropAt(layout: Layout, event: React.DragEvent<HTMLElement>): Drop | null {
  const all = event.currentTarget.getBoundingClientRect()
  const [x, y] = [(event.clientX - all.left) / all.width, (event.clientY - all.top) / all.height]
  const found = boxes(layout.tree).find(({ box: b }) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
  if (!found) return null
  const { pane, box } = found
  const [px, py] = [(x - box.x) / box.w, (y - box.y) / box.h]
  const near: [Side, number][] = [['left', px], ['right', 1 - px], ['up', py], ['down', 1 - py]]
  const [side, away] = near.reduce((a, b) => (b[1] < a[1] ? b : a))
  if (away > 0.25) return { pane, side: null, box }
  return {
    pane,
    side,
    box: {
      x: box.x + (side === 'right' ? box.w / 2 : 0),
      y: box.y + (side === 'down' ? box.h / 2 : 0),
      w: side === 'left' || side === 'right' ? box.w / 2 : box.w,
      h: side === 'up' || side === 'down' ? box.h / 2 : box.h,
    },
  }
}

/** The room for the terminals, and around them what several panes need: a name for each, and edges to drag. */
export function Panes({ host, hidden }: { host: React.Ref<HTMLDivElement>; hidden: boolean }) {
  const layout = useLayout()
  const [drop, setDrop] = useState<Drop | null>(null)
  const list = layout ? boxes(layout.tree) : []
  return (
    <div
      id="terms"
      hidden={hidden}
      onDragOver={(e) => {
        const next = drag.chat !== null && layout ? dropAt(layout, e) : null
        if (next) e.preventDefault()
        setDrop((old) => (old && next && same(old.pane, next.pane) && old.side === next.side ? old : next))
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(null)}
      onDrop={(e) => {
        setDrop(null)
        const to = drag.chat !== null && layout && dropAt(layout, e)
        if (!to) return
        e.preventDefault()
        showBeside(drag.chat!, to.pane, to.side)
        drag.chat = null
      }}
    >
      <div className="host" ref={host} />
      {layout && list.length > 1 && list.map(({ pane, box }) => <Frame key={idOf(pane)} pane={pane} box={box} at={same(pane, layout.at)} />)}
      {layout && edges(layout.tree).map((edge) => <Line key={edge.path} edge={edge} />)}
      {drop && <div className="dropat" style={room(drop.box)} />}
    </div>
  )
}

/** The name of a pane above what it shows. Terminals lie under it, outside React; anything else would be drawn here. */
function Frame({ pane, box, at }: { pane: Pane; box: Box; at: boolean }) {
  const core = useView((v) => v.core)!
  const same = useMemo(() => numbers(core), [core])
  const closeKey = useKey('closePane')
  const chat = chatIn(pane)
  if (!chat) return null
  const number = same.get(chat.id)
  const name = number ? `${chat.title} ${number}` : chat.title
  return (
    <section className={`pane${at ? ' at' : ''}${box.x > 0 ? ' beside' : ''}${box.y > 0 ? ' below' : ''}`} style={room(box)} data-chat={chat.id} aria-label={name}>
      <header
        draggable
        onDragStart={(e) => {
          drag.chat = chat.id
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', chat.title)
        }}
        onDragEnd={() => {
          drag.chat = null
          terminals.focus()
        }}
        onClick={() => select(chat.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          set({ details: false, menu: { x: e.clientX, y: e.clientY, items: menu(chat) } })
        }}
      >
        {statusOf(chat) && <Mark chat={chat} />}
        <span className="nm" title={statusLabel(chat) ? `${name} (${statusLabel(chat)})` : name}>
          {chat.title}
        </span>
        {number && <span className="num">{number}</span>}
        <button
          type="button"
          className="iconbtn"
          title={`Close pane${at ? ` (${closeKey})` : ''}. The chat stays open.`}
          aria-label={`Close the pane of ${name}`}
          onClick={(e) => {
            e.stopPropagation()
            closePane(chatPane(chat.key))
          }}
        >
          <Icon name="x" />
        </button>
      </header>
    </section>
  )
}

const menu = (chat: Chat) => [...paneItems(chat), { label: 'Close chat', run: () => void closeChat(chat.id) }]

/** The edge between two panes, which moves like the one beside the sidebar. */
function Line({ edge: { path, dir, share, box } }: { edge: Edge }) {
  const [on, setOn] = useState(false)
  const self = useRef<HTMLDivElement>(null)
  const row = dir === 'row'
  const at = row ? { left: percent(box.x + box.w * share), top: percent(box.y), height: percent(box.h) } : { top: percent(box.y + box.h * share), left: percent(box.x), width: percent(box.w) }
  return (
    <div
      ref={self}
      className={`edge ${dir}${on ? ' on' : ''}`}
      style={at}
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize panes"
      aria-valuenow={Math.round(share * 100)}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        setOn(true)
      }}
      onPointerMove={(e) => {
        if (!on) return
        const all = self.current!.parentElement!.getBoundingClientRect()
        resizePanes(path, row ? ((e.clientX - all.left) / all.width - box.x) / box.w : ((e.clientY - all.top) / all.height - box.y) / box.h)
      }}
      onLostPointerCapture={() => {
        setOn(false)
        terminals.focus()
      }}
      onKeyDown={(e) => {
        const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]
        if (!by || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return
        e.preventDefault()
        resizePanes(path, share + by * 0.02)
      }}
    />
  )
}
