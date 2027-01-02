import { useEffect, useMemo, useRef, useState } from 'react'
import type { Chat } from '../../shared/protocol'
import { accountItems, actionItems, closeChat, folderItems, moveChat, newTab, paneItems, plusMenu, select, splitItems, terminals, viewItems } from '../actions'
import { mates, numbers, shownIn } from '../groups'
import { useKey } from '../keys'
import { chatPane, has } from '../layout'
import { baseName } from '../paths'
import { set, useView } from '../store'
import { Icon } from './Icon'
import { Mark, statusLabel, statusOf } from './Mark'
import { drag, useLayout } from './Panes'
import { Rename } from './Rename'

/** The chats of the folder on screen, in the order of the sidebar. */
export function Tabs() {
  const core = useView((v) => v.core)!
  const current = useView((v) => v.current)
  const tabs = useMemo(() => mates(core, current), [core, current])
  const same = useMemo(() => numbers(core), [core])
  const hereKey = useKey('newHere')
  const layout = useLayout()
  const line = useRef<HTMLElement>(null)
  useEffect(() => {
    line.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, tabs.length])
  const folder = tabs[0] && shownIn(core, tabs[0].folder)
  if (!folder) return null
  const name = baseName(folder, core.home)
  return (
    <>
      <nav
        ref={line}
        className={`tabs${tabs.length === 1 ? ' one' : ''}`}
        aria-label={`Chats in ${name}`}
        // A plain wheel moves along the line when it does not fit.
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY
        }}
        // Clicking around the tabs leaves the keyboard with the shell.
        onClick={(e) => !(e.target instanceof HTMLInputElement) && terminals.focus()}
      >
        {tabs.map((chat, at) => (
          <Tab key={chat.id} chat={chat} at={at} tabs={tabs} selected={chat.id === current} shown={!!layout && has(layout, chatPane(chat.key))} number={same.get(chat.id)} />
        ))}
      </nav>
      <button type="button" className="iconbtn newtab" title={`New chat in ${name} (${hereKey})`} aria-label={`New chat in ${name}`} onClick={() => void newTab(folder)} onContextMenu={(e) => void plusMenu(e, folder, () => void newTab(folder))}>
        <Icon name="plus" />
      </button>
    </>
  )
}

function Tab({ chat, at, tabs, selected, shown, number }: { chat: Chat; at: number; tabs: Chat[]; selected: boolean; shown: boolean; number: number | undefined }) {
  const renaming = useView((v) => v.renaming?.where === 'top' && v.renaming.chat === chat.id)
  const [over, setOver] = useState<'before' | 'after' | null>(null)
  const label = statusLabel(chat)
  const name = number ? `${chat.title} ${number}` : chat.title
  const asks = chat.status === 'needs_you' || !!chat.copy?.ready
  const rename = () => set({ renaming: { chat: chat.id, where: 'top' } })
  const [left, right] = [tabs[at - 1], tabs[at + 1]]
  return (
    <div
      className={`tab${selected ? ' sel' : shown ? ' shown' : ''}${asks ? ' asks' : ''}${over ? ` ${over}` : ''}`}
      data-chat={chat.id}
      draggable={!renaming && tabs.length > 1}
      onContextMenu={(event) => {
        event.preventDefault()
        set({
          details: false,
          menu: {
            x: event.clientX,
            y: event.clientY,
            items: [
              { label: 'Rename', run: rename },
              ...(left ? [{ label: 'Move left', run: () => moveChat(chat.id, left.id) }] : []),
              ...(right ? [{ label: 'Move right', run: () => moveChat(chat.id, right.id) }] : []),
              ...paneItems(chat),
              ...splitItems(chat),
              ...folderItems(chat.cwd),
              ...viewItems(chat),
              ...accountItems(chat),
              ...actionItems(chat),
              { label: 'Close chat', run: () => void closeChat(chat.id) },
            ],
          },
        })
      }}
      onDragStart={(e) => {
        drag.chat = chat.id
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', chat.title)
        set({ dragged: true })
      }}
      onDragEnd={() => {
        drag.chat = null
        set({ dragged: false })
      }}
      onDragOver={(e) => {
        const from = tabs.findIndex((c) => c.id === drag.chat)
        if (from < 0 || from === at) return
        e.preventDefault()
        setOver(from < at ? 'after' : 'before')
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(null)
        if (drag.chat !== null) moveChat(drag.chat, chat.id)
        drag.chat = null
      }}
    >
      {renaming ? (
        <span className="open name">
          <Rename chat={chat.id} title={chat.title} />
        </span>
      ) : (
        <button
          type="button"
          className="open"
          aria-current={selected || undefined}
          title={`${label ? `${name} (${label})` : name}\nDouble-click to rename`}
          onClick={() => select(chat.id)}
          onDoubleClick={rename}
        >
          {statusOf(chat) && <Mark chat={chat} />}
          <span className={selected ? 'nm name' : 'nm'}>{chat.title}</span>
          {number && <span className="num">{number}</span>}
        </button>
      )}
      {!renaming && (
        <button type="button" className="iconbtn" title="Close chat" aria-label={`Close ${name}`} onClick={() => void closeChat(chat.id)}>
          <Icon name="x" />
        </button>
      )}
    </div>
  )
}
