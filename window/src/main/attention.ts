/** Which chats ask for the user, for notifications and the close dialog. */
import type { Chat } from '../shared/protocol'

export type Ask = 'needs' | 'done' | null

export const ask = (chat: Chat): Ask =>
  chat.status === 'needs_you' ? 'needs' : chat.copy?.ready || chat.status === 'finished' ? 'done' : null

export const agentAtWork = (chat: Chat): boolean =>
  chat.agent !== null && (chat.status === 'working' || chat.status === 'needs_you')

/** The notification to show when a chat changes from `before` to `after`. */
export function notice(before: Chat | undefined, after: Chat): { title: string; body: string } | null {
  const now = ask(after)
  if (!now || (before && ask(before) === now)) return null
  const folder = after.folder.split(/[\\/]/).filter(Boolean).pop() ?? after.folder
  if (now === 'needs') return { title: `${after.title} needs you`, body: `${folder} · waiting for your answer` }
  if (after.copy?.ready) return { title: `${after.title} has changes to review`, body: `${folder} · keep or discard them` }
  return { title: `${after.title} is finished`, body: folder }
}
