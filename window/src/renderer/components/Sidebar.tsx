import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Chat } from '../../shared/protocol'
import { closeChat, folderItems, movePin, newChat, openFolder, select, terminals, togglePin } from '../actions'
import { groups, numbers, type Group } from '../groups'
import { useKey } from '../keys'
import { tilde, baseName, within } from '../paths'
import { get, set, useView } from '../store'
import { History } from './History'
import { Icon } from './Icon'
import { Mark, statusLabel } from './Mark'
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

function Folder({ group, current, home, same }: { group: Group; current: number | null; home: string; same: Map<number, number> }) {
  const [over, setOver] = useState(false)
  const menu = (event: React.MouseEvent) => {
    event.preventDefault()
    const pins = group.pinned ? (get().core?.pinned ?? []) : []
    const at = pins.indexOf(group.path)
    set({
      details: false,
      menu: {
        x: event.clientX,
        y: event.clientY,
        items: [
          { label: 'New chat here', run: () => void openFolder(group.path) },
          { label: group.pinned ? 'Unpin folder' : 'Pin folder', run: () => togglePin(group.path) },
          ...(at > 0 ? [{ label: 'Move up', run: () => movePin(group.path, pins[at - 1]!) }] : []),
          ...(at >= 0 && at < pins.length - 1 ? [{ label: 'Move down', run: () => movePin(group.path, pins[at + 1]!) }] : []),
          ...folderItems(group.path),
        ],
      },
    })
  }
  return (
    <div className={`group${group.pinned ? ' pinned' : ''}`}>
      <div
        className={`fhead${over ? ' dragover' : ''}`}
        data-folder={group.path}
        data-flip={group.path}
        draggable={group.pinned}
        onContextMenu={menu}
        onDragStart={(e) => {
          dragging = group.path
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', group.label)
        }}
        onDragEnd={() => {
          dragging = null
        }}
        onDragOver={(e) => {
          if (!dragging || !group.pinned || dragging === group.path) return
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (dragging) movePin(dragging, group.path)
          dragging = null
        }}
      >
        <button type="button" className="fname" title={`New chat in ${tilde(group.path, home)}`} onClick={() => void openFolder(group.path)}>
          <span className="fg">
            <Icon name={group.pinned ? 'pin' : 'folder'} />
          </span>
          <span>{group.label}</span>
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
      </div>
      {group.chats.map((chat) => (
        <Row key={chat.id} chat={chat} folder={group.path} selected={chat.id === current} home={home} number={same.get(chat.id)} />
      ))}
    </div>
  )
}

function Row({ chat, folder, selected, home, number }: { chat: Chat; folder: string; selected: boolean; home: string; number: number | undefined }) {
  const renaming = useView((v) => v.renaming?.where === 'side' && v.renaming.chat === chat.id)
  const label = statusLabel(chat)
  const name = number ? `${chat.title} ${number}` : chat.title
  const asks = chat.status === 'needs_you' || !!chat.copy?.ready
  const inner = chat.cwd === folder ? null : within(chat.cwd, folder) ? baseName(chat.cwd, home) : tilde(chat.cwd, home)
  const menu = (event: React.MouseEvent) => {
    event.preventDefault()
    set({
      details: false,
      menu: {
        x: event.clientX,
        y: event.clientY,
        items: [
          { label: 'Rename', run: () => set({ renaming: { chat: chat.id, where: 'side' } }) },
          ...folderItems(chat.cwd),
          { label: 'Close chat', run: () => void closeChat(chat.id) },
        ],
      },
    })
  }
  return (
    <div className={`row${selected ? ' sel' : ''}${asks ? ' asks' : ''}`} data-flip={`chat-${chat.id}`} onContextMenu={menu}>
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
      }}
      onPointerMove={(e) => on && resize(e.clientX - (document.getElementById('side')?.getBoundingClientRect().left ?? 0))}
      onLostPointerCapture={() => {
        setOn(false)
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
