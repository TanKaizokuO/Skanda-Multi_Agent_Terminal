import { useEffect, useState } from 'react'
import type { CheckState, Failures, Pull } from '../../shared/protocol'
import { closeOverlays } from '../actions'
import { baseName, tilde } from '../paths'
import { sendFailures, showFailures } from '../pulls'
import { set, useView } from '../store'
import { Icon } from './Icon'
import { Scrim } from './Overlays'

const SIGNS = { passed: 'tick', failed: 'x', running: 'dots' } as const
const STATE = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }
const REVIEW = { approved: 'Approved', changes_requested: 'Changes asked', review_required: 'Review needed' }

const CheckMark = ({ state }: { state: CheckState }) => (
  <span className={`check ${state}`}>{state !== 'skipped' && <Icon name={SIGNS[state]} />}</span>
)

/** The one state of all checks: a failed one counts before a running one. */
const overall = ({ checks }: Pull) => (['failed', 'running', 'passed'] as const).find((s) => checks.some((c) => c.state === s))

/** Only the pull request of this very chat, so that none shows another's while it is asked for. */
const usePull = (chat: number | null) => useView((v) => (v.pull && v.pull.chat === chat ? v.pull : null))

/** In the top line: the number, and in words all that is worth a look. */
export function PullTag({ chat }: { chat: number }) {
  const pull = usePull(chat)
  const open = useView((v) => v.details === 'pull')
  if (!pull) return null
  const live = pull.state === 'open' || pull.state === 'draft'
  const checks = live ? overall(pull) : undefined
  const words = [
    pull.state !== 'open' && STATE[pull.state],
    checks && `Checks ${checks}`,
    live && pull.review && pull.review !== 'review_required' && REVIEW[pull.review],
  ].filter(Boolean)
  const said = [`Pull request #${pull.number}`, ...words].join(', ')
  return (
    <button type="button" className="pulltag" aria-expanded={open} aria-label={said} title={said} onClick={() => set({ details: open ? false : 'pull', menu: null })}>
      {checks && <CheckMark state={checks} />}
      PR #{pull.number}
      {words.length > 0 && <span className="words">{words.join(' · ')}</span>}
    </button>
  )
}

export function PullDetails() {
  const open = useView((v) => v.details === 'pull')
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const home = useView((v) => v.core?.home ?? '')
  const pull = usePull(chat?.id ?? null)
  const [at, setAt] = useState({ left: 0, top: 0 })
  useEffect(() => {
    const tag = document.querySelector('.pulltag')?.getBoundingClientRect()
    if (open && tag) setAt({ left: Math.min(tag.left, innerWidth - 376), top: tag.bottom + 6 })
  }, [open])
  if (!open || !chat || !pull) return null
  return (
    <div className="away" onMouseDown={(e) => e.target === e.currentTarget && closeOverlays()}>
      <div className="pop pull" role="dialog" aria-label="Pull request" style={at}>
        <h3>
          #{pull.number} {pull.title}
        </h3>
        {chat.copy && (
          <p>
            A separate copy has no branch of its own, so this is the pull request of {baseName(pull.folder, home)} itself.
          </p>
        )}
        <dl>
          <dt>State</dt>
          <dd>{STATE[pull.state]}</dd>
          <dt>Review</dt>
          <dd>{pull.review ? REVIEW[pull.review] : 'None'}</dd>
          <dt>Branch</dt>
          <dd>{pull.branch}</dd>
          <dt>Folder</dt>
          <dd>{tilde(pull.folder, home)}</dd>
        </dl>
        <ul aria-label="Checks">
          {pull.checks.map((check, i) => (
            // Two workflows may have one name.
            <li key={i}>
              <CheckMark state={check.state} />
              <span className="name">{check.name}</span>
              <span className="word">{check.state}</span>
            </li>
          ))}
          {!pull.checks.length && <li>No checks</li>}
        </ul>
        <div className="acts">
          <button type="button" className="btn" autoFocus onClick={() => (window.app.openLink(pull.url), closeOverlays())}>
            Open in browser
          </button>
          {pull.checks.some((c) => c.state === 'failed') && (
            <button type="button" className="btn primary" onClick={() => void showFailures(chat.id)}>
              Send failed checks…
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** The whole text that would go to the agent, before it does. */
export function FailuresDialog({ chat, found }: { chat: number; found: Failures | null }) {
  const agent = useView((v) => v.core?.chats.find((c) => c.id === chat)?.agent)
  const asks = useView((v) => v.core?.chats.find((c) => c.id === chat)?.status === 'needs_you')
  const why = !agent ? 'No agent runs in this chat. Start one, then send.' : asks ? 'The agent is asking something. Answer it first.' : null
  const text = found?.text
  return (
    <Scrim label="Failed checks" className="log">
      <h2>{found ? `Failed checks of pull request #${found.number}` : 'Reading the log…'}</h2>
      {found?.notes.map((note) => <p key={note}>{note}</p>)}
      {text && (
        <>
          <p>This is all the agent would get, as one message. {why ?? 'Nothing is sent until you press Send.'}</p>
          <textarea className="preview" aria-label="Message for the agent" readOnly spellCheck={false} value={text} />
        </>
      )}
      <div className="acts">
        <button type="button" className="btn" autoFocus onClick={closeOverlays}>
          {text ? 'Cancel' : 'Close'}
        </button>
        {text && (
          <button type="button" className="btn primary" disabled={!!why} onClick={() => void sendFailures(chat, text)}>
            Send to the agent
          </button>
        )}
      </div>
    </Scrim>
  )
}
