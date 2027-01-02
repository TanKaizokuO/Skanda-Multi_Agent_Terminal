/** The pull request of the chat on screen: when it is asked for, and handing its failed checks to the agent. */
import type { Chat } from '../shared/protocol'
import { chatById, closeOverlays, sentence, talkTrouble, toast } from './actions'
import { get, set, subscribe, type Dialog } from './store'

const app = window.app

/** Asking the core costs nothing: it is the core that asks GitHub at most once a minute. */
const EVERY = app.testing ? 200 : 5000

/** The chat whose agent has stopped, until it has been looked at for that. */
let stopped: number | null = null
let asking: number | null = null

async function look(): Promise<void> {
  const { current, connection } = get()
  if (current === null || connection.state !== 'connected' || asking === current) return
  const after = stopped === current
  asking = current
  const reply = await app.request('pull.get', { chat: current, ...(after ? { stopped: after } : {}) })
  if (asking === current) asking = null
  // Refused while the window is hidden; an older core does not know it.
  if (!reply.ok || get().current !== current) return
  if (after) stopped = null
  const pull = reply.result.pull && { ...reply.result.pull, chat: current }
  if (JSON.stringify(pull) === JSON.stringify(get().pull)) return
  set({ pull, ...(!pull && get().details === 'pull' ? { details: false } : {}) })
}

export function watchPulls(): void {
  let before: Chat | undefined
  subscribe(() => {
    // Chat ids start again with the next core.
    if (get().connection.state !== 'connected' && get().pull) return set({ pull: null })
    const chat = chatById(get().current)
    const was = before
    if (chat === was) return
    before = chat
    if (!chat) return
    const same = was?.id === chat.id
    const busy = (c: Chat) => c.status === 'working' || c.status === 'needs_you'
    if (same && busy(was) && !busy(chat)) stopped = chat.id
    else if (same && was.cwd === chat.cwd && was.folder === chat.folder) return
    void look()
  })
  setInterval(() => void look(), EVERY)
}

/** Shows what would be handed to the agent. Nothing goes to it from here. */
export async function showFailures(chat: number): Promise<void> {
  const reading: Dialog = { type: 'failures', chat, found: null }
  set({ dialog: reading, details: false, menu: null })
  const reply = await app.request('pull.failures', { chat })
  // Left meanwhile.
  if (get().dialog !== reading) return
  if (reply.ok) return set({ dialog: { ...reading, found: reply.result } })
  closeOverlays()
  if (reply.code !== 'disconnected') toast(sentence(reply.message))
}

export async function sendFailures(chat: number, text: string): Promise<void> {
  closeOverlays()
  const reply = await app.request('pull.send', { chat, text })
  if (!reply.ok && reply.code !== 'disconnected') toast(talkTrouble(chat, reply))
}
