import { useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryItem, Quick } from '../../shared/protocol'
import { closeOverlays, goToFolder, newWithQuick, openHistory, recentChats, runQuick, savedEntries, select } from '../actions'
import { numbers } from '../groups'
import { get, useView } from '../store'
import { Icon, type IconName } from './Icon'
import { Scrim } from './Overlays'
import { age, baseName, tilde } from '../paths'

/** `other` is what Shift+Enter does. */
type Item = { kind: 'Chat' | 'Saved' | 'Folder' | 'History'; key: string; name: string; sub: string; open(): void; other?(): void }

const ICONS: Record<Item['kind'], IconName> = { Chat: 'chat', Saved: 'right', Folder: 'folder', History: 'clock' }
const SHOWN = 60

/**
 * One box that goes to a chat, a folder or an old chat, and runs a saved entry. The latest chats
 * come first and the one on screen after them, so that opening it and pressing Enter goes back to
 * the chat before.
 */
export function Switcher() {
  const core = useView((v) => v.core)!
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [old, setOld] = useState<HistoryItem[]>([])
  const [saved, setSaved] = useState<Quick[]>([])
  /** Where the chat on screen is: the entries of that folder show. */
  const here = useView((v) => v.core?.chats.find((c) => c.id === v.current)?.cwd ?? v.core!.mainFolder ?? v.core!.home)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // All history, wherever it is: everything is inside the root.
    const root = window.app.platform === 'win32' ? get().core!.home : '/'
    void window.app.request('history.list', { folder: root, limit: 1000 }).then((r) => r.ok && setOld(r.result))
  }, [])
  useEffect(() => void savedEntries(here).then((all) => setSaved(all ?? [])), [here])

  const all = useMemo<Item[]>(() => {
    const { home, mainFolder, pinned } = core
    const same = numbers(core)
    const latest = recentChats()
    const { current } = get()
    const open = [...latest.filter((c) => c.id !== current), ...latest.filter((c) => c.id === current)]
    const folders = new Set([...open.map((c) => c.folder), mainFolder ?? home, ...pinned, ...old.map((h) => h.folder)])
    return [
      ...open.map((c) => ({ kind: 'Chat' as const, key: `c${c.id}`, name: same.has(c.id) ? `${c.title} ${same.get(c.id)}` : c.title, sub: tilde(c.cwd, home), open: () => select(c.id) })),
      ...saved.map((q) => ({
        kind: 'Saved' as const,
        key: `q${q.id}`,
        name: q.name,
        sub: q.text.replaceAll('\n', ' ⏎ '),
        open: () => void runQuick(q),
        other: () => void newWithQuick(q, here),
      })),
      ...[...folders].map((f) => ({ kind: 'Folder' as const, key: f, name: baseName(f, home), sub: tilde(f, home), open: () => void goToFolder(f) })),
      ...old.map((h) => ({ kind: 'History' as const, key: h.key, name: h.title, sub: `${tilde(h.folder, home)} · ${age(h.closedAt)}`, open: () => void openHistory(h.key) })),
    ]
  }, [core, old, saved, here])

  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  // An entry typed by its whole name goes first: a chat is often named after the command it ran.
  const named = (i: Item) => (i.kind === 'Saved' && i.name.toLowerCase() === query.trim().toLowerCase() ? 0 : 1)
  const found = all
    .filter((i) => words.every((w) => `${i.name} ${i.sub}`.toLowerCase().includes(w)))
    .toSorted((a, b) => named(a) - named(b))
    .slice(0, SHOWN)
  const on = Math.min(at, Math.max(0, found.length - 1))

  useEffect(() => {
    list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }, [on])

  const pick = (item: Item | undefined, other: boolean) => {
    if (!item) return
    closeOverlays()
    if (other && item.other) item.other()
    else item.open()
  }

  return (
    <Scrim label="Quick switcher" className="sw">
      <label className="search">
        <Icon name="search" />
        <input
          autoFocus
          value={query}
          placeholder="Find a chat, folder or old chat"
          aria-label="Find a chat, folder or old chat"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setAt(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const n = found.length || 1
              setAt((on + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              pick(found[on], e.shiftKey)
            }
          }}
        />
      </label>
      <div className="res" ref={list}>
        {found.length ? (
          found.map((item, i) => (
            <button type="button" key={item.key} className={`hrow${i === on ? ' on' : ''}`} onClick={(e) => pick(item, e.shiftKey)} onMouseMove={() => i !== on && setAt(i)}>
              <span className="kind">
                <Icon name={ICONS[item.kind]} />
                {item.kind}
              </span>
              <span className="nm">{item.name}</span>
              <span className="age">{item.sub}</span>
            </button>
          ))
        ) : (
          <div className="empty">Nothing found.</div>
        )}
      </div>
      {found[on]?.kind === 'Saved' && (
        <div className="hint">
          <kbd>Enter</kbd> into this chat
          <kbd>Shift+Enter</kbd> into a new chat
        </div>
      )}
    </Scrim>
  )
}
