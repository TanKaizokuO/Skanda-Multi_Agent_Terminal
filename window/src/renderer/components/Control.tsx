import { useEffect, useState } from 'react'
import { actionsOf, closeOverlays, stopControl } from '../actions'
import { set, useView } from '../store'
import type { Action } from '../../shared/protocol'
import { Scrim } from './Overlays'

const left = (until: number): string => {
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  return seconds > 60 ? `${Math.ceil(seconds / 60)} min left` : `${seconds} s left`
}

/**
 * Says that an agent controls the desktop, for as long as one does. It lies above every dialog, so that Stop can always
 * be pressed. The core draws a second one on the screen itself, for when another app is in front.
 */
export function ControlMark() {
  const control = useView((v) => v.core?.tools?.control)
  const title = useView((v) => v.core?.chats.find((c) => c.id === control?.chat)?.title)
  const busy = useView((v) => v.dialog !== null)
  const [, tick] = useState(0)
  const on = !!control
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [on])
  if (!control) return null
  return (
    <section className="control" aria-label="Control of the desktop">
      <span className="dot" aria-hidden="true" />
      <span className="what" role="status">
        The agent in <b>{title ?? 'a chat'}</b> controls this computer
      </span>
      <span className="left">{left(control.until)}</span>
      {control.stopKey && <span className="left">{control.stopKey.replace('Escape', 'Esc')} stops it</span>}
      <button type="button" className="btn plain" disabled={busy} onClick={() => set({ dialog: { type: 'actions', chat: control.chat }, menu: null, details: false })}>
        What it did
      </button>
      <button type="button" className="btn danger" onClick={() => void stopControl()}>
        Stop
      </button>
    </section>
  )
}

const NAMES: Record<string, string> = {
  list_windows: 'Listed the windows',
  take_picture: 'Took a picture',
  move_pointer: 'Moved the pointer',
  click: 'Clicked',
  scroll: 'Scrolled',
  type_text: 'Typed',
  press_keys: 'Pressed',
}

function told(action: Action): string {
  const { characters, keys, x, y } = action
  const what = [NAMES[action.tool] ?? action.tool]
  if (characters !== null) what.push(`${characters} ${characters === 1 ? 'character' : 'characters'}`)
  if (keys !== null) what.push(keys)
  if (x !== null && y !== null) what.push(`at ${x}, ${y}`)
  return what.join(' ')
}

/** What the agent of a chat did on the desktop, the latest first. */
export function ActionsDialog({ id }: { id: number }) {
  const title = useView((v) => v.core?.chats.find((c) => c.id === id)?.title)
  const acted = useView((v) => v.acted)
  const [actions, setActions] = useState<Action[] | null>(null)
  useEffect(() => {
    let current = true
    void actionsOf(id).then((found) => current && found && setActions(found))
    return () => {
      current = false
    }
  }, [id, acted])
  return (
    <Scrim label="Desktop actions" className="log">
      <h2>What the agent in {title ?? 'this chat'} did on your desktop</h2>
      <p>The last 200 actions, until the chat closes. What it typed is not kept, only how much.</p>
      {actions?.length === 0 && <p>Nothing yet.</p>}
      {!!actions?.length && (
        <ul className="actions" tabIndex={0} aria-label="Actions">
          {actions.map((action, at) => (
            <li key={actions.length - at}>
              <time>{new Date(action.at).toLocaleTimeString()}</time>
              <span>
                {told(action)}
                {action.window && <span className="in"> in {action.window}</span>}
              </span>
              {!action.done && <span className="failed">did not work</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="acts">
        <button type="button" className="btn" autoFocus onClick={closeOverlays}>
          Close
        </button>
      </div>
    </Scrim>
  )
}
