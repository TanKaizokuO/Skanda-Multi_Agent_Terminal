import { useRef } from 'react'
import { rename, terminals } from '../actions'
import { set } from '../store'

/** A chat's name, being typed over. Enter or leaving keeps it; Escape does not. */
export function Rename({ chat, title }: { chat: number; title: string }) {
  const done = useRef(false)
  const finish = (value: string | null) => {
    if (done.current) return
    done.current = true
    if (value === null) {
      set({ renaming: null })
      terminals.focus()
    } else void rename(chat, value)
  }
  return (
    <input
      className="rename"
      aria-label="Chat name"
      defaultValue={title}
      maxLength={200}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value)
        else if (e.key === 'Escape') {
          e.stopPropagation()
          finish(null)
        }
      }}
    />
  )
}
