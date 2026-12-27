import { useEffect, useRef } from 'react'
import { closeFind, find } from '../actions'
import { useView } from '../store'
import { Icon } from './Icon'

/** Finds text in what the chat on screen has printed. */
export function Find() {
  const state = useView((v) => v.find)
  const input = useRef<HTMLInputElement>(null)
  const asked = state?.asked
  // The key pressed again brings the keyboard back here.
  useEffect(() => input.current?.select(), [asked])
  if (!state) return null
  const { query, at, count } = state
  return (
    <div className="find" role="search">
      <Icon name="search" />
      <input
        ref={input}
        autoFocus
        value={query}
        placeholder="Find in this chat"
        aria-label="Find in this chat"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => find(e.target.value, 0)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') find(query, e.shiftKey ? 1 : -1)
          else if (e.key === 'ArrowUp') find(query, -1)
          else if (e.key === 'ArrowDown') find(query, 1)
          else return
          e.preventDefault()
        }}
      />
      <span className="count" aria-live="polite">
        {!query ? '' : !count ? 'None' : at ? `${at} of ${count}` : `${count}${count >= 1000 ? '+' : ''}`}
      </span>
      <button type="button" className="iconbtn" title="Previous (Enter)" aria-label="Previous match" onClick={() => find(query, -1)}>
        <Icon name="up" />
      </button>
      <button type="button" className="iconbtn" title="Next (Shift+Enter)" aria-label="Next match" onClick={() => find(query, 1)}>
        <Icon name="down" />
      </button>
      <button type="button" className="iconbtn" title="Close (Esc)" aria-label="Close find" onClick={closeFind}>
        <Icon name="x" />
      </button>
    </div>
  )
}
