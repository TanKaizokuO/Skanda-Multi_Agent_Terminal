import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { answerClose, answerUnsaved, closeChat, closeOverlays, confirmPaste, discardChanges, keepChanges } from '../actions'
import { workersOf } from '../groups'
import { baseName, tilde } from '../paths'
import { set, useView, type MenuItem } from '../store'
import { AccountDialog } from './Accounts'
import { ActionsDialog } from './Control'
import { Mark } from './Mark'
import { FailuresDialog, PullDetails } from './Pull'
import { Settings } from './Settings'
import { Switcher } from './Switcher'

export function Overlays() {
  return (
    <>
      <Dialogs />
      <Menu />
      <Details />
      <PullDetails />
      <Toast />
    </>
  )
}

/** A dimmed window with one box on it. Clicking the dimness leaves. */
export function Scrim({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && closeOverlays()}>
      <div
        ref={box}
        className={`dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          // Focus stays inside the box.
          const all = [...box.current!.querySelectorAll<HTMLElement>('button:enabled, input, select, textarea')]
          const at = all.indexOf(document.activeElement as HTMLElement)
          e.preventDefault()
          all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus()
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** Edits that would be lost: of one file as its pane closes, or of all as the window does. */
function Unsaved({ path }: { path: string | null }) {
  const files = useView((v) => v.files)
  const home = useView((v) => v.core?.home ?? '')
  const all = path === null
  return (
    <Scrim label="Unsaved changes">
      <h2>Save the changes?</h2>
      {all ? (
        <>
          <p>These files have changes that are not saved.</p>
          <ul>
            {Object.keys(files)
              .filter((p) => files[p]!.dirty)
              .map((p) => (
                <li key={p} title={p}>
                  {tilde(p, home)}
                </li>
              ))}
          </ul>
        </>
      ) : (
        <p>{baseName(path)} has changes that are not saved.</p>
      )}
      <div className="acts">
        <button type="button" className="btn" onClick={closeOverlays}>
          Cancel
        </button>
        <button type="button" className="btn" onClick={() => void answerUnsaved('discard')}>
          Discard
        </button>
        <button type="button" className="btn primary" autoFocus onClick={() => void answerUnsaved('save')}>
          {all ? 'Save all' : 'Save'}
        </button>
      </div>
    </Scrim>
  )
}

function Dialogs() {
  const dialog = useView((v) => v.dialog)
  const core = useView((v) => v.core)
  if (!dialog || !core) return null
  if (dialog.type === 'switcher') return <Switcher />
  if (dialog.type === 'failures') return <FailuresDialog chat={dialog.chat} found={dialog.found} />
  if (dialog.type === 'unsaved') return <Unsaved path={dialog.path} />
  if (dialog.type === 'settings') return core.mainFolder ? <Settings /> : null
  if (dialog.type === 'account') return <AccountDialog chat={dialog.chat} />
  if (dialog.type === 'actions') return <ActionsDialog id={dialog.chat} />
  if (dialog.type === 'stop') {
    const chat = core.chats.find((c) => c.id === dialog.chat)
    if (!chat) return null
    const workers = workersOf(core.chats, chat).filter((c) => c.agent)
    if (workers.length) {
      return (
        <Scrim label="Close chat">
          <h2>Close {chat.title}?</h2>
          <p>What should happen to its workers? Changes in separate copies wait in their chats either way.</p>
          <ul>
            {workers.map((c) => (
              <li key={c.id}>
                <Mark chat={c} />
                {c.title}
                {c.status === 'needs_you' && <span className="faint"> · waiting for your answer</span>}
              </li>
            ))}
          </ul>
          <div className="acts">
            <button type="button" className="btn" onClick={closeOverlays}>
              Cancel
            </button>
            <button type="button" className="btn" onClick={() => (closeOverlays(), void closeChat(chat.id, true, 'stop'))}>
              Stop them
            </button>
            <button type="button" className="btn primary" autoFocus onClick={() => (closeOverlays(), void closeChat(chat.id, true))}>
              Keep them running
            </button>
          </div>
        </Scrim>
      )
    }
    return (
      <Scrim label="Close chat">
        <h2>Close {chat.title}?</h2>
        <p>Something is still running in it. Closing the chat stops it.</p>
        <div className="acts">
          <button type="button" className="btn" autoFocus onClick={closeOverlays}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={() => (closeOverlays(), void closeChat(chat.id, true))}>
            Close chat
          </button>
        </div>
      </Scrim>
    )
  }
  if (dialog.type === 'close') {
    const busy = core.chats.filter((c) => c.agent && (c.status === 'working' || c.status === 'needs_you'))
    return (
      <Scrim label="Close window">
        <h2>Agents are still running</h2>
        <p>What should happen to them when the window closes?</p>
        <ul>
          {busy.map((c) => (
            <li key={c.id}>
              <Mark chat={c} />
              {c.title}
              <span className="faint">
                · {baseName(c.folder, core.home)}
                {c.status === 'needs_you' ? ' · waiting for your answer' : ''}
              </span>
            </li>
          ))}
        </ul>
        <div className="acts">
          <button type="button" className="btn" onClick={closeOverlays}>
            Cancel
          </button>
          <button type="button" className="btn" title="Ends every shell, then closes. Your chats open again next time." onClick={() => answerClose('stop')}>
            Stop them
          </button>
          <button type="button" className="btn primary" autoFocus onClick={() => answerClose('keep')}>
            Keep them running
          </button>
        </div>
      </Scrim>
    )
  }
  if (dialog.type === 'discard') {
    const chat = core.chats.find((c) => c.id === dialog.chat)
    if (!chat?.copy) return null
    const n = chat.copy.filesChanged
    return (
      <Scrim label="Discard changes">
        <h2>
          Discard {n} changed {n === 1 ? 'file' : 'files'}?
        </h2>
        <p>
          Everything changed in the separate copy is thrown away. {baseName(chat.folder, core.home)} stays as it is. This
          cannot be undone.
        </p>
        <div className="acts">
          <button type="button" className="btn" autoFocus onClick={closeOverlays}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={() => void discardChanges(chat.id)}>
            Discard changes
          </button>
        </div>
      </Scrim>
    )
  }
  if (dialog.type === 'conflict') {
    const chat = core.chats.find((c) => c.id === dialog.chat)
    if (!chat) return null
    const { files } = dialog
    const folder = baseName(chat.folder, core.home)
    return (
      <Scrim label="Changes that clash">
        <h2>
          {files.length} {files.length === 1 ? 'file was' : 'files were'} also changed in {folder}
        </h2>
        <p>
          Nothing has been changed yet. You can keep everything now: both versions are then in {folder}, with marks
          between them to clean up, or side by side where a file cannot be marked.
        </p>
        <pre className="preview">{files.slice(0, 6).join('\n')}{files.length > 6 ? `\n… and ${files.length - 6} more` : ''}</pre>
        <div className="acts">
          <button type="button" className="btn" autoFocus onClick={closeOverlays}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={() => void keepChanges(chat.id, true)}>
            Keep both versions
          </button>
        </div>
      </Scrim>
    )
  }
  return (
    <Scrim label="Paste several lines">
      <h2>Paste {dialog.lines} lines?</h2>
      <p>This program runs each line as soon as it arrives.</p>
      <pre className="preview">{dialog.text.split(/\r\n?|\n/).slice(0, 6).join('\n').slice(0, 600)}{dialog.lines > 6 ? '\n…' : ''}</pre>
      <div className="acts">
        <button type="button" className="btn" autoFocus onClick={closeOverlays}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={() => confirmPaste(dialog.text, dialog.chat)}>
          Paste
        </button>
      </div>
    </Scrim>
  )
}

function Menu() {
  const menu = useView((v) => v.menu)
  return menu ? <OpenMenu key={`${menu.x},${menu.y}`} {...menu} /> : null
}

function OpenMenu({ x, y, items }: { x: number; y: number; items: MenuItem[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const box = ref.current!
    setAt({ left: Math.max(6, Math.min(x, innerWidth - box.offsetWidth - 6)), top: Math.max(6, Math.min(y, innerHeight - box.offsetHeight - 6)) })
    box.querySelector('button')?.focus()
  }, [x, y])
  return (
    <div className="away" onMouseDown={(e) => e.target === e.currentTarget && closeOverlays()} onContextMenu={(e) => e.preventDefault()}>
      <div
        ref={ref}
        className="menu"
        role="menu"
        style={at}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const all = [...ref.current!.querySelectorAll('button')]
          const i = all.indexOf(document.activeElement as HTMLButtonElement)
          all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
        }}
      >
        {items.map((item, i) => (
          <button
            type="button"
            role="menuitem"
            // Two saved entries may have one name.
            key={i}
            onClick={() => {
              set({ menu: null })
              item.run()
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** What "separate copy" means for this chat. */
function Details() {
  const open = useView((v) => v.details === true)
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const home = useView((v) => v.core?.home ?? '')
  const controls = useView((v) => !!v.core?.tools?.groups.some((g) => g.id === 'computer' && g.on))
  const [at, setAt] = useState({ left: 0, top: 0 })
  useEffect(() => {
    const tag = document.querySelector('.copytag')?.getBoundingClientRect()
    if (open && tag) setAt({ left: Math.min(tag.left, innerWidth - 356), top: tag.bottom + 6 })
  }, [open])
  if (!open || !chat?.copy) return null
  const folder = baseName(chat.folder, home)
  return (
    <div className="away" onMouseDown={(e) => e.target === e.currentTarget && closeOverlays()}>
      <div className="pop" role="dialog" aria-label="Separate copy details" style={at}>
        <p>
          This chat works on its own copy of {folder}, so agents do not overwrite each other. Nothing reaches the folder
          until you press Keep changes. The copy started from the last commit, without files Git ignores.
        </p>
        <dl>
          <dt>Folder</dt>
          <dd>{tilde(chat.folder, home)}</dd>
          <dt>Changed</dt>
          <dd>{chat.copy.filesChanged ? `${chat.copy.filesChanged} files` : 'Nothing yet'}</dd>
        </dl>
        {controls && (
          <button type="button" className="btn" onClick={() => set({ dialog: { type: 'actions', chat: chat.id }, details: false })}>
            Desktop actions…
          </button>
        )}
      </div>
    </div>
  )
}

function Toast() {
  const toast = useView((v) => v.toast)
  return (
    <div className="toasts" aria-live="polite">
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
