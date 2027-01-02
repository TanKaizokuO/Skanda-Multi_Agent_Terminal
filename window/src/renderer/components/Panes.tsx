import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import type { Chat } from '../../shared/protocol'
import { chatIn, closeChat, closePane, giveKeyboard, isTalk, keyboardTo, onScreen, paneItems, resizePanes, select, showBeside, terminals, toggleFormatted, viewItems } from '../actions'
import { numbers } from '../groups'
import { mac, useKey } from '../keys'
import { baseName } from '../paths'
import { PageFrame } from './Page'
import { boxes, chatPane, edges, idOf, same, type Box, type Edge, type Layout, type Pane, type Side } from '../layout'
import { set, useView } from '../store'
import { Icon } from './Icon'
import { Mark, statusLabel, statusOf } from './Mark'

// Loaded with the first file, so that a start without one is not slower.
const FileBody = lazy(() => import('./Editor'))
// The same with the first conversation.
const Talk = lazy(() => import('./Talk'))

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
  // The pane of the only chat beside files stays: without a chat there is nothing to show them beside.
  const lone = list.filter(({ pane }) => pane.type === 'chat').length === 1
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
      {layout &&
        list.map(({ pane, box }) => {
          const chat = chatIn(pane)
          return (
            chat &&
            isTalk(chat) && (
              <Suspense key={chat.key} fallback={null}>
                <Talk chat={chat} at={same(pane, layout.at)} paned={list.length > 1} style={room(box)} />
              </Suspense>
            )
          )
        })}
      {layout &&
        list.length > 1 &&
        list.map(({ pane, box }) => {
          const Kind = { chat: Frame, file: FileFrame, browser: PageFrame }[pane.type]
          return <Kind key={idOf(pane)} pane={pane} box={box} at={same(pane, layout.at)} lone={lone} />
        })}
      {layout && edges(layout.tree).map((edge) => <Line key={edge.path} edge={edge} />)}
      {drop && <div className="dropat" style={room(drop.box)} />}
    </div>
  )
}

export const frame = (box: Box, at: boolean) => ({ className: `pane${at ? ' at' : ''}${box.x > 0 ? ' beside' : ''}${box.y > 0 ? ' below' : ''}`, style: room(box) })

/** The name of a pane above what it shows. Terminals lie under it, outside React. */
function Frame({ pane, box, at, lone }: { pane: Pane; box: Box; at: boolean; lone: boolean }) {
  const core = useView((v) => v.core)!
  const same = useMemo(() => numbers(core), [core])
  const closeKey = useKey('closePane')
  const chat = chatIn(pane)
  if (!chat) return null
  const number = same.get(chat.id)
  const name = number ? `${chat.title} ${number}` : chat.title
  return (
    <section {...frame(box, at)} data-chat={chat.id} aria-label={name}>
      <header
        draggable
        onDragStart={(e) => {
          drag.chat = chat.id
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', chat.title)
          set({ dragged: true })
        }}
        onDragEnd={() => {
          drag.chat = null
          set({ dragged: false })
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
        {!lone && (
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
        )}
      </header>
    </section>
  )
}

/** A file: its name above its text. */
function FileFrame({ pane, box, at }: { pane: Pane; box: Box; at: boolean }) {
  const path = pane.type === 'file' ? pane.path : ''
  const file = useView((v) => v.files[path])
  const closeKey = useKey('closePane')
  if (pane.type !== 'file') return null
  const name = baseName(path)
  // From the folder it was opened from.
  const within = path.slice(pane.root.length + 1) || name
  const markdown = /\.(md|markdown|mdown|mkd)$/i.test(name)
  const look = frame(box, at)
  return (
    <section {...look} className={`${look.className} file`} data-file={path} aria-label={name} onFocus={() => giveKeyboard(pane)}>
      <header onClick={() => keyboardTo(pane)}>
        <span className="nm" title={path}>
          {within}
        </span>
        {file?.dirty && <span className="unsaved" role="img" aria-label="not saved" title={`Not saved. ${mac ? '⌘' : 'Ctrl+'}S saves.`} />}
        {file?.status === 'ready' && !file.bytes && (markdown || file.kind !== 'text') && (
          <button
            type="button"
            className="btn plain formatted"
            aria-pressed={file.formatted === markdown}
            onClick={(e) => {
              e.stopPropagation()
              giveKeyboard(pane)
              toggleFormatted(path)
            }}
          >
            {markdown ? 'Formatted' : 'Text'}
          </button>
        )}
        <button
          type="button"
          className="iconbtn"
          title={`Close pane${at ? ` (${closeKey})` : ''}`}
          aria-label={`Close ${name}`}
          onClick={(e) => {
            e.stopPropagation()
            closePane(pane)
          }}
        >
          <Icon name="x" />
        </button>
      </header>
      <Suspense fallback={<div className="filebody" tabIndex={-1} />}>
        <FileBody root={pane.root} path={path} at={at} />
      </Suspense>
    </section>
  )
}

const menu = (chat: Chat) => [...paneItems(chat), ...viewItems(chat), { label: 'Close chat', run: () => void closeChat(chat.id) }]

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
        set({ dragged: true })
      }}
      onPointerMove={(e) => {
        if (!on) return
        const all = self.current!.parentElement!.getBoundingClientRect()
        resizePanes(path, row ? ((e.clientX - all.left) / all.width - box.x) / box.w : ((e.clientY - all.top) / all.height - box.y) / box.h)
      }}
      onLostPointerCapture={() => {
        setOn(false)
        set({ dragged: false })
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
