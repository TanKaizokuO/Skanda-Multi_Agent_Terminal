import type { Chat } from '../../shared/protocol'

export type Status = 'needs' | 'ready' | 'working' | 'exited' | ''

export const statusOf = (chat: Chat): Status =>
  chat.status === 'needs_you'
    ? 'needs'
    : chat.copy?.ready || chat.status === 'finished'
      ? 'ready'
      : chat.status === 'working'
        ? 'working'
        : chat.status === 'exited'
          ? 'exited'
          : ''

const LABEL: Record<Status, string> = {
  needs: 'needs you',
  ready: 'finished',
  working: 'working',
  exited: 'shell ended',
  '': '',
}

export const statusLabel = (chat: Chat): string =>
  chat.copy?.ready && chat.status !== 'needs_you' ? 'changes to review' : LABEL[statusOf(chat)]

/** Percent of the whole processor that these chats use together; 0 when none is heavy. */
export const loadOf = (chats: Chat[]): number => Math.min(100, chats.reduce((sum, c) => sum + (c.load ?? 0), 0))

export function Mark({ chat }: { chat: Chat }) {
  const label = statusLabel(chat)
  return <span className={`mark ${statusOf(chat)}`} {...(label ? { role: 'img', 'aria-label': label } : {})} />
}

/** Shown only while the programs of a chat, or of a folded folder, keep the processor busy. */
export function Load({ chats }: { chats: Chat[] }) {
  const percent = loadOf(chats)
  if (!percent) return null
  const text = `Uses ${percent}% of the processor, with everything started here`
  return (
    <span className="load" role="img" aria-label={text} title={text}>
      {[25, 50, 75].map((from) => (
        <i key={from} className={percent >= from ? 'on' : ''} />
      ))}
      <span>{percent}%</span>
    </span>
  )
}
