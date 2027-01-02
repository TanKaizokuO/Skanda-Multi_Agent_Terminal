import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Chat } from '../../shared/protocol'
import { accountItems, actionItems, closeChat, fold, folderItems, joinFolder, movePin, newChat, newIn, openFolder, openSwitcher, plusMenu, select, splitFolder, splitItems, startOrchestrator, stopWorkers, terminals, togglePin, viewItems } from '../actions'
import { groups, leadOf, numbers, pins, whereIn, workersOf, type Group } from '../groups'
import { useKey } from '../keys'
import { tilde } from '../paths'
import { get, set, useView } from '../store'
import { History } from './History'
import { Icon } from './Icon'
import { Load, Mark, statusLabel, statusOf } from './Mark'
import { Rename } from './Rename'

export function Sidebar() {
  const width = useView((v) => v.sidebarWidth)
  const hidden = useView((v) => v.sidebarHidden)
  const core = useView((v) => v.core)
  const current = useView((v) => v.current)
  const list = useMemo(() => (core ? groups(core) : []), [core])
  const same = useMemo(() => (core ? numbers(core) : new Map<number, number>()), [core])
  const scroller = useGlide()
  const newKey = useKey('newChat')
  const goKey = useKey('switcher')
  if (!core) return null
  const pinned = list.filter((g) => g.pinned)
  const others = list.filter((g) => !g.pinned)
  const main = core.mainFolder ?? core.home
  const folder = (g: Group) => <Folder key={g.path} group={g} current={current} home={core.home} same={same} />
  return (
    <>
      <nav
        id="side"
        aria-label="Chats"
        hidden={hidden}
        style={{ width }}
        // Clicking around the sidebar leaves the keyboard with the shell.
        onClick={(e) => !(e.target instanceof HTMLInputElement) && terminals.focus()}
      >
        <button type="button" className="newchat" title={`New chat at ${tilde(main, core.home)}`} onClick={() => void newChat()}>
          <Icon name="plus" />
          <span>New chat</span>
          <kbd>{newKey}</kbd>
        </button>
        {core.tools?.groups.some((g) => g.id === 'orchestrator' && g.on) && (
          <button
            type="button"
            className="lead"
            title="Start an agent in the folder on screen that splits a task between workers"
            onClick={() => void startOrchestrator()}
          >
            <Icon name="crew" />
            <span>Orchestrator</span>
          </button>
        )}
        <button type="button" className="goto" title="Go to an open chat, a folder or an old chat" onClick={openSwitcher}>
          <Icon name="search" />
          <span>Go to…</span>
          <kbd>{goKey}</kbd>
        </button>
        <div className="folders" ref={scroller}>
          {pinned.map(folder)}
          {pinned.length > 0 && others.length > 0 && <div className="sep" />}
          {others.map(folder)}
        </div>
        <History />
      </nav>
      {!hidden && <Grip />}
    </>
  )
}

/** The folder being dragged; a drag only ever starts and ends in this list. */
let dragging: string | null = null

/** What a drop does: puts the folder into this one, or moves a pin before or after it. */
type Drop = 'into' | 'before' | 'after'
const EDGE = 8

function dropOn(group: Group, event: React.DragEvent<HTMLElement>): Drop | null {
  const { core } = get()
  if (!core || !dragging || dragging === group.path) return null
  // Only pins have an order of their own.
  if (!group.pinned || !pins(core).includes(dragging)) return 'into'
  const top = event.currentTarget.getBoundingClientRect().top
  const bottom = event.currentTarget.lastElementChild!.getBoundingClientRect().bottom
  return event.clientY < top + EDGE ? 'before' : event.clientY > bottom - EDGE ? 'after' : 'into'
}

function Folder({ group, current, home, same }: { group: Group; current: number | null; home: string; same: Map<number, number> }) {
  const [over, setOver] = useState<Drop | null>(null)
  const { path, chats } = group
  const hereKey = useKey('newHere')
  // The key opens a chat in the folder on screen, so only that one names it.
  const here = chats.some((c) => c.id === current)
  // Without chats there is nothing to hide.
  const folded = useView((v) => v.folded.includes(path)) && chats.length > 0
  // What a folded folder must not hide: a chat that asks, else one that is done, else one at work.
  const telling = folded ? (['needs', 'ready', 'working'] as const).map((s) => chats.find((c) => statusOf(c) === s)).find(Boolean) : undefined
  const menu = (event: React.MouseEvent) => {
    event.preventDefault()
    const { core } = get()
    const order = core ? pins(core) : []
    const at = order.indexOf(group.path)
    set({
      details: false,
      menu: {
        x: event.clientX,
        y: event.clientY,
        items: [
          { label: 'New chat here', run: () => void openFolder(group.path) },
          ...group.parts.map((p) => ({ label: `New chat in ${p.label}`, run: () => void openFolder(p.path) })),
          ...group.parts.map((p) => ({ label: `Take ${p.label} out`, run: () => void splitFolder(p.path) })),
          { label: group.pinned ? 'Unpin folder' : 'Pin folder', run: () => togglePin(group.path) },
          ...(at > 0 ? [{ label: 'Move up', run: () => movePin(group.path, order[at - 1]!) }] : []),
          ...(at >= 0 && at < order.length - 1 ? [{ label: 'Move down', run: () => movePin(group.path, order[at + 1]!) }] : []),
          ...folderItems(group.path),
        ],
      },
    })
  }
  return (
    <div
      className={`group${group.pinned ? ' pinned' : ''}${folded ? ' folded' : ''}${chats.length ? '' : ' bare'}${over ? ` ${over}` : ''}`}
      onDragOver={(e) => {
        const drop = dropOn(group, e)
        setOver(drop)
        if (drop) e.preventDefault()
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)}
      onDrop={(e) => {
        e.preventDefault()
        const drop = dropOn(group, e)
        setOver(null)
        if (dragging && drop === 'into') void joinFolder(dragging, group.path)
        else if (dragging && drop) movePin(dragging, group.path, drop === 'after')
        dragging = null
      }}
    >
      <div
        className={`fhead${folded && here ? ' sel' : ''}`}
        data-folder={group.path}
        data-flip={group.path}
        draggable
        onContextMenu={menu}
        onDragStart={(e) => {
          dragging = group.path
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', group.label)
        }}
        onDragEnd={() => {
          dragging = null
        }}
      >
        <button
          type="button"
          className="fname"
          title={tilde(path, home)}
          aria-expanded={chats.length ? !folded : undefined}
          onClick={() => chats.length > 0 && fold(path, !folded)}
        >
          <span className="fg">
            <Icon name={group.pinned ? 'pin' : 'folder'} />
          </span>
          <span className="nm">{group.label}</span>
          {folded && <span className="num">{chats.length}</span>}
          {telling && <Mark chat={telling} />}
          {folded && <Load chats={chats} />}
        </button>
        <button
          type="button"
          className="iconbtn"
          title={group.pinned ? 'Unpin folder' : 'Pin folder'}
          aria-label={`${group.pinned ? 'Unpin' : 'Pin'} ${group.label}`}
          aria-pressed={group.pinned}
          onClick={() => togglePin(group.path)}
        >
          <Icon name="pin" />
        </button>
        <button
          type="button"
          className="iconbtn add"
          title={`New chat in ${group.label}${here ? ` (${hereKey})` : ''}`}
          aria-label={`New chat in ${group.label}`}
          onClick={() => void newIn(path)}
          onContextMenu={(e) => void plusMenu(e, path, () => void newIn(path))}
        >
          <Icon name="plus" />
        </button>
      </div>
      {!folded && chats.map((chat) => (
        <Row key={chat.id} chat={chat} group={group} selected={chat.id === current} home={home} number={same.get(chat.id)} />
      ))}
    </div>
  )
}

function Row({ chat, group, selected, home, number }: { chat: Chat; group: Group; selected: boolean; home: string; number: number | undefined }) {
  const renaming = useView((v) => v.renaming?.where === 'side' && v.renaming.chat === chat.id)
  const label = statusLabel(chat)
  const name = number ? `${chat.title} ${number}` : chat.title
  const asks = chat.status === 'needs_you' || !!chat.copy?.ready
  const inner = whereIn(group, chat, home)
  const worker = !!leadOf(group.chats, chat)
  const leads = workersOf(group.chats, chat).some((c) => c.agent)
  const menu = (event: React.MouseEvent) => {
    event.preventDefault()
    set({
      details: false,
      menu: {
        x: event.clientX,
        y: event.clientY,
        items: [
          { label: 'Rename', run: () => set({ renaming: { chat: chat.id, where: 'side' } }) },
          ...splitItems(chat),
          ...folderItems(chat.cwd),
          ...viewItems(chat),
          ...accountItems(chat),
          ...actionItems(chat),
          ...(leads ? [{ label: 'Stop all workers', run: () => stopWorkers(chat.id) }] : []),
          { label: 'Close chat', run: () => void closeChat(chat.id) },
        ],
      },
    })
  }
  return (
    <div className={`row${selected ? ' sel' : ''}${asks ? ' asks' : ''}${worker ? ' worker' : ''}`} data-flip={`chat-${chat.id}`} onContextMenu={menu}>
      {renaming ? (
        <span className="open">
          <Mark chat={chat} />
          <Rename chat={chat.id} title={chat.title} />
        </span>
      ) : (
        <button
          type="button"
          className="open"
          aria-current={selected || undefined}
          title={label ? `${name} (${label})` : name}
          onClick={() => select(chat.id)}
          onDoubleClick={() => set({ renaming: { chat: chat.id, where: 'side' } })}
        >
          <Mark chat={chat} />
          <span className="nm">{chat.title}</span>
          {number && <span className="num">{number}</span>}
          {inner && <span className="in">{inner}</span>}
          <Load chats={[chat]} />
        </button>
      )}
      {leads && (
        <button type="button" className="iconbtn" title="Stop all workers" aria-label={`Stop all workers of ${name}`} onClick={() => stopWorkers(chat.id)}>
          <Icon name="stop" />
        </button>
      )}
      <button type="button" className="iconbtn" title="Close chat" aria-label={`Close ${name}`} onClick={() => void closeChat(chat.id)}>
        <Icon name="x" />
      </button>
    </div>
  )
}

/** The bar between the sidebar and the terminal. */
function Grip() {
  const [on, setOn] = useState(false)
  const width = useView((v) => v.sidebarWidth)
  const resize = (next: number) => set({ sidebarWidth: Math.round(Math.max(190, Math.min(420, next))) })
  return (
    <div
      id="grip"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      className={on ? 'on' : ''}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        setOn(true)
        set({ dragged: true })
      }}
      onPointerMove={(e) => on && resize(e.clientX - (document.getElementById('side')?.getBoundingClientRect().left ?? 0))}
      onLostPointerCapture={() => {
        setOn(false)
        set({ dragged: false })
        terminals.focus()
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          resize(width + (e.key === 'ArrowLeft' ? -16 : 16))
        }
      }}
    />
  )
}

/** Rows and folder names glide from where they were to where they are now. */
function useGlide() {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const now = new Map<string, number>()
    for (const node of root.querySelectorAll<HTMLElement>('[data-flip]')) {
      const key = node.dataset.flip!
      // The place in the list, so that scrolling is not mistaken for moving.
      const top = node.offsetTop
      now.set(key, top)
      if (still || !before.current.size) continue
      const old = before.current.get(key)
      if (old === undefined) {
        node.animate([{ opacity: 0, transform: 'translateX(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' })
      } else if (Math.abs(old - top) > 1) {
        node.animate([{ transform: `translateY(${old - top}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.4,0,.2,1)' })
      }
    }
    before.current = now
  })
  return ref
}
