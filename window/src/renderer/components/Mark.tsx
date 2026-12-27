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

export function Mark({ chat }: { chat: Chat }) {
  const label = statusLabel(chat)
  return <span className={`mark ${statusOf(chat)}`} {...(label ? { role: 'img', 'aria-label': label } : {})} />
}
