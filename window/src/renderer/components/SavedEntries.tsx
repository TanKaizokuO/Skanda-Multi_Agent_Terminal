import { useEffect, useRef, useState } from 'react'
import type { Quick } from '../../shared/protocol'
import { moveQuick, removeQuick, saveQuick } from '../actions'
import { shownIn } from '../groups'
import { tilde } from '../paths'
import { useView } from '../store'
import { Icon } from './Icon'

type Draft = Omit<Quick, 'id'> & { id?: number }

/** The part of Settings where commands and prompts are saved under a name. */
export function SavedEntries() {
  const entries = useView((v) => v.quick)
  const core = useView((v) => v.core)!
  const [draft, setDraft] = useState<Draft | null>(null)
  /** The entry whose Delete has been pressed once. */
  const [sure, setSure] = useState<number | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** The button that gets the keyboard once the list stands again: its place moves, or it goes. */
  const next = useRef<string | null>(null)
  useEffect(() => {
    if (next.current === null || draft) return
    const found = next.current ? list.current?.querySelector<HTMLElement>(`[data-do="${next.current}"]`) : null
    ;(found ?? add.current)?.focus()
    next.current = null
  }, [draft, entries])

  const where = (folder: string | null) => (folder === null ? 'Every folder' : tilde(folder, core.home))
  const heading = <h3>Saved commands and prompts</h3>
  if (!entries) {
    return (
      <>
        {heading}
        <div className="set note">An older Skanda still runs in the background. Restart the computer to save commands.</div>
      </>
    )
  }
  const close = (focus: string) => {
    next.current = focus
    setDraft(null)
  }
  return (
    <>
      {heading}
      <div ref={list}>
        {entries.map((q, i) =>
          draft?.id === q.id ? (
            <Editor key={q.id} draft={draft} set={setDraft} close={() => close(`edit-${q.id}`)} />
          ) : (
            <div className="set saved" key={q.id}>
              <span>
                {q.name}
                <small title={q.text}>
                  {where(q.folder)} · {q.run ? 'runs at once' : 'typed only'}
                </small>
              </span>
              <span className="picks">
                {([-1, 1] as const).map((by) => (
                  <button
                    type="button"
                    className="btn"
                    key={by}
                    data-do={`${by}-${q.id}`}
                    aria-label={`Move ${q.name} ${by < 0 ? 'up' : 'down'}`}
                    aria-disabled={!entries[i + by]}
                    onClick={() => {
                      next.current = `${by}-${q.id}`
                      moveQuick(q.id, by)
                    }}
                  >
                    <Icon name={by < 0 ? 'up' : 'down'} />
                  </button>
                ))}
                <button type="button" className="btn" data-do={`edit-${q.id}`} aria-label={`Edit ${q.name}`} onClick={() => setDraft(q)}>
                  Edit
                </button>
                <button
                  type="button"
                  className={`btn${sure === q.id ? ' danger' : ''}`}
                  aria-label={sure === q.id ? `Really delete ${q.name}` : `Delete ${q.name}`}
                  onBlur={() => setSure(null)}
                  onClick={() => {
                    if (sure !== q.id) return setSure(q.id)
                    next.current = ''
                    removeQuick(q.id)
                  }}
                >
                  {sure === q.id ? 'Really?' : 'Delete'}
                </button>
              </span>
            </div>
          ),
        )}
      </div>
      {draft && draft.id === undefined ? (
        <Editor draft={draft} set={setDraft} close={() => close('')} />
      ) : (
        <div className="set">
          <span>
            <small>Run one with the switcher, or from the right-click menu of a + button.</small>
          </span>
          <button type="button" className="btn" ref={add} onClick={() => setDraft({ name: '', text: '', folder: null, run: false })}>
            Add
          </button>
        </div>
      )}
    </>
  )
}

function Editor({ draft, set, close }: { draft: Draft; set(draft: Draft): void; close(): void }) {
  const core = useView((v) => v.core)!
  const current = useView((v) => v.current)
  const here = core.chats.find((c) => c.id === current)?.cwd
  /** Folders to pick from: those the window knows of, the one on screen first. */
  const [chosen, setChosen] = useState<string[]>([])
  const listed = core.chats.flatMap((c) => [c.cwd, shownIn(core, c.folder)])
  const folders = [...new Set([draft.folder, here, ...chosen, ...core.pinned, ...listed, core.mainFolder])].filter((f): f is string => !!f)
  const choose = async () => {
    const folder = await window.app.chooseFolder()
    if (!folder) return
    setChosen([...chosen, folder])
    set({ ...draft, folder })
  }
  return (
    <form
      className="entry"
      aria-label={draft.id === undefined ? 'New entry' : 'Change entry'}
      onSubmit={(e) => {
        e.preventDefault()
        void saveQuick(draft).then((saved) => saved && close())
      }}
    >
      <input autoFocus required maxLength={200} value={draft.name} placeholder="Name" aria-label="Name" autoComplete="off" spellCheck={false} onChange={(e) => set({ ...draft, name: e.target.value })} />
      <textarea required rows={4} value={draft.text} placeholder="Command or prompt" aria-label="Command or prompt" spellCheck={false} onChange={(e) => set({ ...draft, text: e.target.value })} />
      <span className="where">
        <select aria-label="Folder" value={draft.folder ?? ''} onChange={(e) => set({ ...draft, folder: e.target.value || null })}>
          <option value="">Every folder</option>
          {folders.map((f) => (
            <option key={f} value={f}>
              {tilde(f, core.home)}
            </option>
          ))}
        </select>
        <button type="button" className="btn" onClick={() => void choose()}>
          Other folder…
        </button>
      </span>
      <div className="set">
        <span>
          Run at once
          <small>Enter follows the text at a shell prompt or with an agent. Off, it is only typed.</small>
        </span>
        <button type="button" role="switch" className="switch" aria-label="Run at once" aria-checked={draft.run} onClick={() => set({ ...draft, run: !draft.run })} />
      </div>
      <div className="acts">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          Save
        </button>
      </div>
    </form>
  )
}
