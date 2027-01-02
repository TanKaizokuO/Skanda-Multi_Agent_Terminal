import { copyText, permitTools, switchTools } from '../actions'
import { baseName } from '../paths'
import { useView } from '../store'

/**
 * Asks whether the agent in the chat on screen may use a group of tools. It never takes the keyboard, because the
 * user may be typing; other chats show that they need the user, as for any question.
 */
export function Question() {
  const core = useView((v) => v.core)
  const current = useView((v) => v.current)
  const ask = core?.tools?.asks.find((a) => a.chat === current)
  const group = core?.tools?.groups.find((g) => g.id === ask?.group)
  if (!ask || !group) return null
  const other = group.id === 'computer' && core?.chats.find((c) => c.id === core.tools?.control?.chat && c.id !== ask.chat)
  const answer = (to: 'ask' | 'allow' | 'never') => () => void permitTools(ask.chat, ask.group, to)
  return (
    <section className="question" role="alertdialog" aria-label="An agent asks">
      <h2>Let the agent {group.name[0]?.toLowerCase() + group.name.slice(1)}?</h2>
      <p>
        {group.about}
        {other && ` This takes it away from ${other.title}.`}
      </p>
      <div className="acts">
        <button type="button" className="btn plain" title="Refuses this and every later time in this chat" onClick={answer('never')}>
          Never
        </button>
        <button type="button" className="btn" title="Refuses this time" onClick={answer('ask')}>
          Not now
        </button>
        <button type="button" className="btn primary" onClick={answer('allow')}>
          {group.minutes ? `Allow for ${group.minutes} minutes` : 'Allow for this chat'}
        </button>
      </div>
    </section>
  )
}

/** The part of Settings about them. A core older than the tools has none. */
export function ToolSettings() {
  const core = useView((v) => v.core)
  if (!core?.tools) return null
  const { groups, answers, stopLine } = core.tools
  return (
    <>
      <h3>What agents may use</h3>
      {groups.map((group) => (
        <div key={group.id}>
          <div className="set">
            <span>
              {group.name}
              <small className="long">
                {group.about}
                {group.id !== 'orchestrator' && ' Each chat asks first.'}
                {group.id === 'computer' && !group.problem && ' An agent that already runs gets it after its next start.'}
              </small>
              {group.problem && <small className="long">{group.problem}</small>}
            </span>
            <button type="button" role="switch" className="switch" aria-label={group.name} aria-checked={group.on} disabled={!!group.problem} onClick={() => void switchTools(group.id, !group.on)} />
          </div>
          {group.id === 'computer' && group.on && stopLine && (
            <div className="set">
              <span>
                A stop key of your own
                <small className="long">
                  Ctrl+Alt+Esc stops the agent in front of any app, unless your Sway configuration uses that key. This line there
                  gives you another one; choose any key.
                </small>
                <code className="line">{stopLine}</code>
              </span>
              <button type="button" className="btn" aria-label="Copy the line for Sway" onClick={() => copyText(stopLine)}>
                Copy
              </button>
            </div>
          )}
          {answers.map((answer) => {
            const chat = core.chats.find((c) => c.id === answer.chat)
            if (!chat || answer.group !== group.id) return null
            return (
              <div className="set key" key={chat.id}>
                <span>
                  {chat.title} · {baseName(chat.folder, core.home)}: {answer.allow ? 'allowed' : 'never'}
                </span>
                <button type="button" className="btn" aria-label={`Ask again in ${chat.title}`} onClick={() => void permitTools(chat.id, group.id, 'ask')}>
                  Ask again
                </button>
              </div>
            )
          })}
        </div>
      ))}
    </>
  )
}
