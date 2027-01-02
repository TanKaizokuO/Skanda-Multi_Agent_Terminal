import { useEffect, useRef, useState } from 'react'
import type { Account, AgentId, Chat } from '../../shared/protocol'
import { accountName, addAccount, chooseAccount, closeOverlays, removeAccount, renameAccount, setAccount, signIn, switchAccounts } from '../actions'
import { tilde } from '../paths'
import { useView } from '../store'
import { Scrim } from './Overlays'

const AGENTS: [AgentId, string][] = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
]
const agentName = (id: string) => AGENTS.find(([agent]) => agent === id)![1]

/** The accounts to pick from; the normal one is always there. */
function Options({ accounts }: { accounts: Account[] }) {
  return (
    <>
      <option value="">Your normal account</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </>
  )
}

/** The part of Settings about them. */
export function AccountSettings() {
  const core = useView((v) => v.core)!
  /** The account that is renamed or about to go, or `new`. */
  const [open, setOpen] = useState<{ id: string; to: 'rename' | 'remove' | 'add' } | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** The row that gets the keyboard once its form has gone. */
  const next = useRef<string | null>(null)
  useEffect(() => {
    if (open || next.current === null) return
    const row = next.current ? list.current?.querySelector<HTMLElement>(`[data-account="${next.current}"] button`) : null
    ;(row ?? add.current)?.focus()
    next.current = null
  }, [open])
  if (!core.accounts) {
    return (
      <>
        <h3>Accounts</h3>
        <div className="set note">An older Skanda still runs in the background. Restart the computer to use several accounts.</div>
      </>
    )
  }
  const { list: all, chosen, switch: on } = core.accounts
  const close = (focus: string) => {
    next.current = focus
    setOpen(null)
  }
  return (
    <>
      <h3>Accounts</h3>
      <div className="set">
        <span>
          <small className="long">
            An account has a folder of its own, where Claude Code or Codex keeps the sign-in. Settings, memory, hooks,
            MCP servers and conversations of your normal account are not in it. Skanda never reads a sign-in.
          </small>
        </span>
      </div>
      <div ref={list}>
        {all.map((a) => {
          if (open?.id !== a.id) {
            return (
              <div className="set saved" key={a.id} data-account={a.id}>
                <span>
                  {a.name}
                  <small title={a.folder}>{agentName(a.agent)}</small>
                </span>
                <span className="picks">
                  <button type="button" className="btn" aria-label={`Sign in to ${a.name}`} title="Opens a chat where the agent asks for it" onClick={() => void signIn(a.id)}>
                    Sign in…
                  </button>
                  <button type="button" className="btn" aria-label={`Rename ${a.name}`} onClick={() => setOpen({ id: a.id, to: 'rename' })}>
                    Rename
                  </button>
                  <button type="button" className="btn" aria-label={`Remove ${a.name}`} onClick={() => setOpen({ id: a.id, to: 'remove' })}>
                    Remove
                  </button>
                </span>
              </div>
            )
          }
          if (open.to === 'rename') {
            return <Name key={a.id} label="Rename account" name={a.name} close={() => close(a.id)} save={async (name) => (await renameAccount(a.id, name)) && close(a.id)} />
          }
          return (
            <div className="entry" role="group" aria-label="Remove account" key={a.id}>
              <p>
                Remove {a.name} from Skanda? Nothing is deleted. Its sign-in, settings and conversations stay in{' '}
                {tilde(a.folder, core.home)}. To be rid of them, delete that folder yourself. Chats that have used this
                account keep it.
              </p>
              <div className="acts">
                <button type="button" className="btn" autoFocus onClick={() => close(a.id)}>
                  Cancel
                </button>
                <button type="button" className="btn danger" onClick={() => (removeAccount(a.id), close(''))}>
                  Remove
                </button>
              </div>
            </div>
          )
        })}
      </div>
      {open?.to === 'add' ? (
        <Name label="New account" name="" close={() => close('')} save={(name, agent) => addAccount(agent, name)} />
      ) : (
        <div className="set">
          <span>
            <small className="long">Some providers limit the use of several accounts. You are responsible for that: check their terms.</small>
          </span>
          <button type="button" className="btn" aria-label="Add an account" ref={add} onClick={() => setOpen({ id: '', to: 'add' })}>
            Add
          </button>
        </div>
      )}
      {AGENTS.map(([agent, name]) => {
        const own = all.filter((a) => a.agent === agent)
        return (
          own.length > 0 && (
            <div className="set" key={agent}>
              <span>
                {name} in new chats
                <small>A chat keeps its account</small>
              </span>
              <select aria-label={`${name} in new chats`} value={chosen[agent]} onChange={(e) => chooseAccount(agent, e.target.value)}>
                <Options accounts={own} />
              </select>
            </div>
          )
        )
      })}
      {all.some((a) => a.agent === 'claude') && (
        <div className="set">
          <span>
            Change account after a usage limit
            <small className="long">
              Off, Skanda asks. On, Claude Code goes on with another account by itself: with the same conversation, and it
              waits for your next message. For Codex, Skanda cannot tell that a limit was reached.
            </small>
          </span>
          <button type="button" role="switch" className="switch" aria-label="Change account after a usage limit" aria-checked={on} onClick={() => switchAccounts(!on)} />
        </div>
      )}
    </>
  )
}

/** The form for a new account, or for a new name. */
function Name({ label, name, close, save }: { label: string; name: string; close(): void; save(name: string, agent: AgentId): unknown }) {
  const [text, setText] = useState(name)
  const [agent, setAgent] = useState<AgentId>('claude')
  const fresh = !name
  return (
    <form
      className="entry"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault()
        void save(text, agent)
      }}
    >
      <span className="where">
        <input autoFocus required maxLength={200} value={text} placeholder="Name, such as Work" aria-label="Account name" autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} />
        {fresh && (
          <select aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value as AgentId)}>
            {AGENTS.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
      </span>
      {fresh && <p>A chat opens where the agent itself asks you to sign in.</p>}
      <div className="acts">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          {fresh ? 'Add and sign in' : 'Save'}
        </button>
      </div>
    </form>
  )
}

/** Another account for one chat, from its right-click menu. */
export function AccountDialog({ chat: id }: { chat: number }) {
  const chat = useView((v) => v.core?.chats.find((c) => c.id === id))
  const accounts = useView((v) => v.core?.accounts)
  const agents = AGENTS.filter(([agent]) => accounts?.list.some((a) => a.agent === agent))
  const [agent, setAgent] = useState<AgentId>(agents.find(([a]) => a === chat?.agent)?.[0] ?? agents[0]?.[0] ?? 'claude')
  const now = chat?.accounts?.[agent] ?? accounts?.chosen[agent] ?? ''
  const [picked, setPicked] = useState<string | null>(null)
  if (!chat || !accounts) return null
  const own = accounts.list.filter((a) => a.agent === agent)
  const account = picked ?? now
  // One that is off the list cannot be chosen again, but the chat may still have it.
  const gone = now !== '' && !own.some((a) => a.id === now)
  return (
    <Scrim label="Account of this chat">
      <h2>Account of {chat.title}</h2>
      <p>It counts from the next start of the agent in this chat. One that runs now keeps its account.</p>
      <div className="entry bare">
        {agents.length > 1 && (
          <select aria-label="Agent" value={agent} onChange={(e) => (setAgent(e.target.value as AgentId), setPicked(null))}>
            {agents.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        <select autoFocus aria-label={`Account for ${agentName(agent)}`} value={account} onChange={(e) => setPicked(e.target.value)}>
          {gone && <option value={now}>A removed account</option>}
          <Options accounts={own} />
        </select>
      </div>
      <div className="acts">
        <button type="button" className="btn" onClick={closeOverlays}>
          Cancel
        </button>
        {agent === 'claude' && chat.agent === 'claude' && chat.status !== 'working' && (
          <button type="button" className="btn" disabled={account === (chat.account ?? now)} title="Starts Claude Code again with the same conversation" onClick={() => void setAccount(chat.id, agent, account, true)}>
            Change now
          </button>
        )}
        <button type="button" className="btn primary" onClick={() => (account === now ? closeOverlays() : void setAccount(chat.id, agent, account))}>
          From the next start
        </button>
      </div>
    </Scrim>
  )
}

/**
 * Offers another account once a limit has stopped Claude Code in the chat on screen. Like `Question`, it never takes
 * the keyboard.
 */
export function LimitQuestion() {
  const core = useView((v) => v.core)
  const current = useView((v) => v.current)
  const chat = core?.chats.find((c) => c.id === current)
  /** Chats whose user stays with the account, until their next limit. */
  const [stay, setStay] = useState<number[]>([])
  const limited = (core?.chats ?? []).filter((c) => c.limited).map((c) => c.id)
  const over = stay.some((id) => !limited.includes(id))
  useEffect(() => {
    if (over) setStay((all) => all.filter((id) => limited.includes(id)))
  })
  if (!chat?.limited || stay.includes(chat.id)) return null
  const all = ['', ...(core?.accounts?.list ?? []).filter((a) => a.agent === 'claude').map((a) => a.id)]
  const others = all.filter((id) => id !== (chat.account ?? ''))
  if (!others.length) return null
  return (
    <section className="question" role="alertdialog" aria-label="A limit was reached">
      <h2>Go on with another account?</h2>
      <p>
        A limit has stopped Claude Code with {accountName(chat.account ?? '')}. With another account it starts again with
        the same conversation and waits for your next message. It then has the settings, hooks and MCP servers of that
        account.
      </p>
      <div className="acts">
        <button type="button" className="btn plain" onClick={() => setStay([...stay, chat.id])}>
          Stay
        </button>
        {others.map((id) => (
          <button type="button" className="btn" key={id} onClick={() => void setAccount(chat.id, 'claude', id, true)}>
            Use {accountName(id)}
          </button>
        ))}
      </div>
    </section>
  )
}

/** Says beside a chat that its agent does not run with the normal account. */
export function AccountTag({ chat }: { chat: Chat }) {
  // So that a new name shows here too.
  useView((v) => v.core?.accounts)
  if (!chat.agent || !chat.account) return null
  return (
    <span className="acct" title={`${agentName(chat.agent)} runs with this account`}>
      {accountName(chat.account)}
    </span>
  )
}
