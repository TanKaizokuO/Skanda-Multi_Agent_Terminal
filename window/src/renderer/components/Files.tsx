/** The files of the folder on screen, read from the core one level at a time, as they are opened. */
import { useEffect, useRef, useState } from 'react'
import type { Entry } from '../../shared/protocol'
import { closeFiles, filesRoot, openFile } from '../actions'
import { explain } from '../documents'
import { useKey } from '../keys'
import { baseName } from '../paths'
import { useView } from '../store'
import { Icon } from './Icon'

type Listing = { version: string; entries: Entry[]; more: number } | { version: ''; problem: string }
type Row = { path: string; name: string; dir: boolean; ignored: boolean; depth: number; parent: string | null } | { note: string; depth: number; key: string }

/** Between two looks for files that came or went. */
const LOOK = 2000

/** The folders that are open, by list, so that a list that comes back is as it was. */
const opened = new Map<string, Set<string>>()

const join = (dir: string, name: string): string => {
  const mark = dir.includes('/') ? '/' : '\\'
  return dir.endsWith(mark) ? dir + name : dir + mark + name
}

export default function Files() {
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const home = useView((v) => v.core?.home ?? '')
  const key = useKey('files')
  const root = chat && filesRoot(chat)
  return (
    <aside id="files" aria-label="Files" tabIndex={-1}>
      <header>
        <span className="nm" title={root}>
          {chat ? baseName(chat.folder, home) : 'Files'}
        </span>
        <button type="button" className="iconbtn" aria-label="Close files" title={`Close files (${key})`} onClick={closeFiles}>
          <Icon name="x" />
        </button>
      </header>
      {root ? <Tree key={root} root={root} /> : <p className="none">No chat is open.</p>}
    </aside>
  )
}

function Tree({ root }: { root: string }) {
  const files = useView((v) => v.files)
  const [lists, setLists] = useState<Record<string, Listing>>({})
  const [open, setOpen] = useState<ReadonlySet<string>>(() => opened.get(root) ?? new Set())
  const [at, setAt] = useState<string | null>(null)
  const known = useRef(lists)
  known.current = lists
  const tree = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let gone = false
    const look = (dir: string) => {
      const had = known.current[dir]
      void window.app.request('files.list', { root, path: dir, ...(had?.version ? { known: had.version } : {}) }).then((reply) => {
        if (gone) return
        if (!reply.ok) {
          const problem = explain(reply)
          return setLists((all) => {
            const old = all[dir]
            return old && 'problem' in old && old.problem === problem ? all : { ...all, [dir]: { version: '', problem } }
          })
        }
        const { version, entries, more = 0 } = reply.result
        if (entries) setLists((all) => ({ ...all, [dir]: { version, entries, more } }))
      })
    }
    const all = () => {
      if (!document.hidden) for (const dir of [root, ...open]) look(dir)
    }
    all()
    const timer = window.setInterval(all, LOOK)
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [root, open])

  const rows: Row[] = []
  const walk = (dir: string, depth: number, parent: string | null) => {
    const list = lists[dir]
    if (!list) return void rows.push({ note: 'Reading…', depth, key: dir })
    if ('problem' in list) return void rows.push({ note: list.problem, depth, key: dir })
    for (const entry of list.entries) {
      const path = join(dir, entry.name)
      rows.push({ ...entry, path, depth, parent })
      if (entry.dir && open.has(path)) walk(path, depth + 1, path)
    }
    if (!list.entries.length && depth === 0) rows.push({ note: 'This folder is empty.', depth, key: dir })
    if (list.more) rows.push({ note: `${list.more} more are not shown.`, depth, key: `${dir} more` })
  }
  walk(root, 0, null)

  const first = rows.find((r) => 'path' in r)?.path ?? null
  const tabbed = rows.some((r) => 'path' in r && r.path === at) ? at : first

  // A list that has just been asked for takes the keyboard.
  useEffect(() => {
    const list = tree.current?.closest('#files')
    if (first && list && document.activeElement === list) tree.current!.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
  }, [first])

  const toggle = (path: string, on: boolean) => {
    const next = new Set(open)
    if (on) next.add(path)
    else for (const p of next) if (p === path || p.startsWith(join(path, ''))) next.delete(p)
    opened.set(root, next)
    setOpen(next)
  }

  return (
    <div
      ref={tree}
      className="tree"
      role="tree"
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
        if (e.key === 'Escape') {
          e.preventDefault()
          return closeFiles()
        }
        const all = [...tree.current!.querySelectorAll<HTMLButtonElement>('button')]
        const i = all.indexOf(document.activeElement as HTMLButtonElement)
        const row = rows.find((r): r is Extract<Row, { path: string }> => 'path' in r && r.path === all[i]?.dataset.path)
        let to: HTMLElement | undefined
        if (e.key === 'ArrowDown') to = all[i + 1]
        else if (e.key === 'ArrowUp') to = all[i - 1]
        else if (e.key === 'Home') to = all[0]
        else if (e.key === 'End') to = all.at(-1)
        else if (e.key === 'ArrowRight' && row?.dir) {
          if (!open.has(row.path)) toggle(row.path, true)
          else to = all[i + 1]
        } else if (e.key === 'ArrowLeft' && row) {
          if (row.dir && open.has(row.path)) toggle(row.path, false)
          else to = all.find((b) => b.dataset.path === row.parent)
        } else return
        e.preventDefault()
        to?.focus()
      }}
    >
      {rows.map((row) =>
        'note' in row ? (
          <p className="none" key={row.key} style={{ paddingLeft: 12 + row.depth * 14 }}>
            {row.note}
          </p>
        ) : (
          <button
            type="button"
            key={row.path}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.dir ? open.has(row.path) : undefined}
            className={row.ignored ? 'ignored' : undefined}
            title={row.ignored ? `${row.name} (ignored by Git)` : row.name}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            tabIndex={row.path === tabbed ? 0 : -1}
            data-path={row.path}
            onFocus={() => setAt(row.path)}
            onClick={() => (row.dir ? toggle(row.path, !open.has(row.path)) : openFile(root, row.path))}
          >
            <span className="chevron">{row.dir && <Icon name={open.has(row.path) ? 'down' : 'right'} />}</span>
            <span className="nm">{row.name}</span>
            {files[row.path]?.dirty && <span className="unsaved" role="img" aria-label="not saved" />}
          </button>
        ),
      )}
    </div>
  )
}
