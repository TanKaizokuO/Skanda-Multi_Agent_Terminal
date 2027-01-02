/** What a pane with a file shows: its text in the editor or formatted, and what stands in the way of saving it. */
import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import { attach, focus, measure, open, overwrite, reload, save, text, watch } from '../documents'
import { mac } from '../keys'
import { get, useView } from '../store'
import { Markdown } from './Markdown'

export default function FileBody({ root, path, at }: { root: string; path: string; at: boolean }) {
  const file = useView((v) => v.files[path])
  const size = useView((v) => v.fontSize)
  const body = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const ready = file?.status === 'ready'
  const formatted = ready && file.formatted
  const edit = file?.edit
  const source = useMemo(() => (formatted ? text(path) : ''), [formatted, path, edit])

  useEffect(() => open(root, path), [root, path])
  useEffect(() => watch(path), [path])
  useEffect(() => (ready ? attach(path, host.current!) : undefined), [path, ready])
  useEffect(() => measure(path), [size, path, formatted])
  // The pane with the keyboard hands it to what it shows.
  useEffect(() => {
    const { dialog, renaming } = get()
    if (!at || dialog || renaming) return
    if (formatted) body.current?.querySelector<HTMLElement>('.rendered')?.focus()
    else if (ready) focus(path)
    else body.current?.focus()
  }, [at, ready, formatted, path])

  return (
    <div
      ref={body}
      className="filebody"
      tabIndex={-1}
      style={{ '--code-size': `${size}px` } as CSSProperties}
      onKeyDown={(e) => {
        const held = (mac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey
        if (!held || e.key.toLowerCase() !== 's') return
        e.preventDefault()
        void save(path)
      }}
    >
      {file?.disk === 'changed' && (
        <div className="trouble" role="alert">
          <span>This file changed on disk.</span>
          <button type="button" className="btn" onClick={() => void reload(path)}>
            Load from disk
          </button>
          <button type="button" className="btn" onClick={() => void overwrite(path)}>
            Save mine over it
          </button>
        </div>
      )}
      {file?.disk === 'deleted' && (
        <div className="trouble" role="alert">
          <span>This file was deleted.</span>
          <button type="button" className="btn" onClick={() => void overwrite(path)}>
            Save it again
          </button>
        </div>
      )}
      {ready && file.problem && (
        <div className="trouble" role="alert">
          <span>{file.problem}</span>
        </div>
      )}
      {!ready && <p className="none">{file?.status === 'refused' ? file.problem : 'Opening…'}</p>}
      {formatted && <Markdown source={source} />}
      <div className="code" ref={host} hidden={!ready || formatted} />
    </div>
  )
}
