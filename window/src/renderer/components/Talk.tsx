/** A chat with Claude Code as a conversation, in the place of its terminal. All text in it is data, and never HTML. */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import type { Chat, TalkItem } from '../../shared/protocol'
import { answerRequest, dropFiles, entered, interrupt, sendMessage, setView, terminals } from '../actions'
import { get, useView } from '../store'
import { draftOf, drawn, follow, holds, older, onDraft, onTalk, placeOf, plain, setDraft, talkOf, type Talk as Said } from '../talks'
import { Icon } from './Icon'
import { Message } from './Markdown'

/** The height of a line that was not drawn yet. */
const GUESS = 64
/** How long a request stands before its buttons work, so that a click meant for something else does not answer it. */
const CALM = 700

const PERMISSIONS = 'Claude Code asks for permission here as after a new start. The permission mode of the terminal is not taken over.'

function useDraft<T>(key: string, none: T): [T, (value: T | undefined) => void] {
  const value = useSyncExternalStore(onDraft, () => draftOf(key, none))
  return [value, (next) => setDraft(key, next)]
}

export default function Talk({ chat, at, paned, style }: { chat: Chat; at: boolean; paned: boolean; style: CSSProperties }) {
  const talk = useSyncExternalStore(onTalk, () => talkOf(chat.id))
  const size = useView((v) => v.fontSize)
  const [dropping, setDropping] = useState(false)
  const room = useRef<HTMLDivElement>(null)
  useEffect(() => void follow(chat.id), [chat.id])
  useEffect(() => {
    const { dialog, renaming, menu, find } = get()
    if (at && !dialog && !renaming && !menu && !find) terminals.focus()
  }, [at])
  const asks = useMemo(() => talk.items.filter((i) => i.state === 'waiting'), [talk.items])
  return (
    <section
      className={`talk${paned ? ' paned' : ''}${dropping ? ' dropping' : ''}`}
      data-chat={chat.id}
      aria-label="Conversation"
      style={{ ...style, '--size': `${size}px` } as CSSProperties}
      onFocus={() => entered(chat.id)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={(e) => {
        setDropping(false)
        const files = [...e.dataTransfer.files]
        if (!files.length) return
        e.preventDefault()
        entered(chat.id)
        dropFiles(files)
      }}
    >
      <Lines chat={chat.id} talk={talk} room={room} />
      <Requests chat={chat} asks={asks} />
      {talk.state === 'starting' && (
        <p className="talkstate starting" role="status">
          <span className="mark working" />
          Claude Code starts…
        </p>
      )}
      {talk.state === 'ended' && (
        <div className="talkstate" role="status">
          <span>{talk.why ?? 'Claude Code has ended.'}</span>
          <button type="button" className="btn" onClick={() => void setView(chat.id, 'terminal')}>
            Terminal
          </button>
          {chat.status !== 'exited' && (
            <button type="button" className="btn primary" onClick={() => void setView(chat.id, 'talk')}>
              Continue
            </button>
          )}
        </div>
      )}
      <Field chat={chat} asked={asks.length > 0} room={room} />
    </section>
  )
}

/** What is drawn: requests that wait stand below, and the window adds two lines of its own. */
function linesOf({ items, more, shortened, began }: Said): TalkItem[] {
  const all = items.filter((i) => i.state !== 'waiting')
  const note = (n: number, text: string): TalkItem => ({ n, kind: 'note', text })
  // Between two items, whose numbers are whole.
  if (began !== null && (!items.length || began >= items[0]!.n || !(more || shortened))) all.splice(placeOf(all, began + 0.5), 0, note(began + 0.5, PERMISSIONS))
  if (shortened && !more) all.unshift(note((items[0]?.n ?? 0) - 0.5, 'The beginning is not held any more.'))
  return all
}

/**
 * The lines, of which only those near the part that is seen are drawn. Where the user is hangs on a line and not on a
 * number of pixels, so nothing moves under their eyes when lines above it get their real height or older ones come.
 */
function Lines({ chat, talk, room }: { chat: number; talk: Said; room: React.RefObject<HTMLDivElement | null> }) {
  const lines = useMemo(() => linesOf(talk), [talk.items, talk.more, talk.shortened, talk.began])
  const list = useRef<HTMLDivElement>(null)
  const sizes = useRef(new Map<number, number>()).current
  const open = useRef(new Set<number>()).current
  const seen = useRef({ height: 0, top: 0 }).current
  const [, draw] = useReducer((count: number) => count + 1, 0)

  // What was drawn last, and what the user has scrolled it to since. Text that streams in can be drawn before the
  // browser tells of that, and must not take it back.
  const now = useRef({ lines, tops: [0] }).current
  const el = room.current
  if (el && now.lines.length && Math.abs(el.scrollTop - seen.top) >= 1) {
    const [top, up] = [el.scrollTop, el.scrollTop < seen.top]
    const left = el.scrollHeight - el.clientHeight - top
    seen.top = top
    const at = drawn(now.tops, top, 0, 0)[0]
    // At the end already, which has come up by itself when something got lower.
    const stays = !holds.get(chat) && left < 1
    holds.set(chat, stays || (!up && left < 4) ? null : { n: now.lines[at]!.n, top: now.tops[at]! - top })
  }

  const tops = [0]
  for (const { n } of lines) tops.push(tops.at(-1)! + (sizes.get(n) ?? GUESS))
  const end = Math.max(0, tops.at(-1)! - seen.height)
  const hold = holds.get(chat) ?? null
  const from = hold && lines.length ? Math.min(end, Math.max(0, tops[Math.min(placeOf(lines, hold.n), lines.length - 1)]! - hold.top)) : end
  const [first, stop] = drawn(tops, from, seen.height, Math.max(600, seen.height))

  const { found } = talk
  useLayoutEffect(() => {
    if (!found) return
    holds.set(chat, { n: found.n, top: seen.height / 3 })
    draw()
  }, [found])

  useLayoutEffect(() => {
    const el = room.current!
    Object.assign(now, { lines, tops })
    let changed = el.clientHeight !== seen.height
    seen.height = el.clientHeight
    for (const line of list.current!.children as Iterable<HTMLElement>) {
      const [n, height] = [Number(line.dataset.n), line.getBoundingClientRect().height]
      if (Math.abs((sizes.get(n) ?? -1) - height) < 0.01) continue
      sizes.set(n, height)
      changed = true
    }
    // Before anything is painted, until every line in sight has its height.
    if (changed) {
      seen.top = el.scrollTop
      return draw()
    }
    if (hold && from >= end - 0.5 && holds.get(chat) === hold) holds.set(chat, null)
    if (Math.abs(el.scrollTop - from) >= 1) el.scrollTop = from
    seen.top = el.scrollTop
    if (first === 0 && talk.more) void older(chat)
  })

  // The pane, and a line that grows by itself, as one with a diagram does.
  useEffect(() => {
    const observer = new ResizeObserver(() => draw())
    observer.observe(room.current!)
    observer.observe(list.current!)
    return () => observer.disconnect()
  }, [])

  const toggle = useCallback((n: number) => {
    // The line that was pressed stays where it is.
    holds.set(chat, { n, top: now.tops[placeOf(now.lines, n)]! - room.current!.scrollTop })
    if (!open.delete(n)) open.add(n)
    draw()
  }, [chat])

  return (
    <div
      ref={room}
      className="lines"
      role="log"
      aria-label="Messages"
      aria-live="off"
      tabIndex={0}
      // The app's own are not drawn again.
      onScroll={(e) => Math.abs(e.currentTarget.scrollTop - seen.top) >= 1 && flushSync(draw)}
      onClick={(e) => {
        // A click brings the keyboard to the message field, as it does to a terminal. Selected text stays selected.
        if (getSelection()?.isCollapsed === false || (e.target as HTMLElement).closest('a, button, pre')) return
        e.currentTarget.parentElement!.querySelector<HTMLElement>('.say')?.focus()
      }}
    >
      <div style={{ height: tops[first] }} />
      <div ref={list}>
        {lines.slice(first, stop).map((item) => (
          <Row key={item.n} item={item} open={open.has(item.n)} found={found?.n === item.n} toggle={toggle} />
        ))}
      </div>
      <div style={{ height: tops.at(-1)! - tops[stop]! }} />
    </div>
  )
}

const Cut = ({ cut }: { cut: boolean | undefined }) => (cut ? <p className="cut">This is too long to show. The rest is left out.</p> : null)

const Row = memo(function Row({ item, open, found, toggle }: { item: TalkItem; open: boolean; found: boolean; toggle(n: number): void }) {
  const { kind, n, text, cut } = item
  return (
    <div className={`line ${kind}${found ? ' found' : ''}`} data-n={n}>
      {kind === 'user' ? (
        <div className="said" dir="auto">
          {text}
          <Cut cut={cut} />
        </div>
      ) : kind === 'text' ? (
        <>
          <Message source={text} whole={!item.open} />
          <Cut cut={cut} />
        </>
      ) : kind === 'thinking' || kind === 'tool' || kind === 'ask' ? (
        <Fold item={item} open={open} toggle={() => toggle(n)} />
      ) : (
        <p className="quiet">
          {plain(text)}
          {item.again ? ` (${item.again + 1} times)` : ''}
        </p>
      )}
    </div>
  )
})

const STATES: Partial<Record<NonNullable<TalkItem['state']>, string>> = {
  running: 'running', done: 'done', failed: 'failed', stopped: 'stopped', allowed: 'allowed', refused: 'refused', withdrawn: 'not asked any more',
}

/** Thinking, the use of a tool, or the answer to a request: one line that opens. */
function Fold({ item, open, toggle }: { item: TalkItem; open: boolean; toggle(): void }) {
  const { kind, text, tool, about, input, result, state, questions, answers } = item
  const thinking = kind === 'thinking'
  const word = thinking ? (item.open ? 'running' : '') : questions && state === 'allowed' ? 'answered' : ((state && STATES[state]) ?? '')
  return (
    <>
      <button type="button" className="fold" aria-expanded={open} onClick={toggle}>
        <span className="arrow"><Icon name="right" /></span>
        <b>{thinking ? 'Thinking' : questions ? 'Question' : plain(tool ?? 'Tool')}</b>
        <span className="about" title={about && plain(about)}>{plain(questions?.[0]?.question ?? about ?? '')}</span>
        {word === 'running' ? <span className="mark working" role="img" aria-label="running" /> : <span className={`word ${state ?? ''}`}>{word}</span>}
      </button>
      {open && (
        <div className="opened">
          {thinking && <div className="thought" dir="auto">{text || 'Nothing is shown of it.'}</div>}
          {questions?.map(({ question }, i) => (
            <p key={i}>
              {plain(question)} <b>{plain([answers?.[question] ?? []].flat().join(', ')) || 'No answer'}</b>
            </p>
          ))}
          {!questions && input && <pre aria-label="Input" tabIndex={0}>{plain(input)}</pre>}
          {result !== undefined && <pre aria-label="Result" tabIndex={0}>{result || 'Nothing came back.'}</pre>}
          {kind === 'ask' && text && <p>You said: {text}</p>}
          <Cut cut={item.cut} />
        </div>
      )}
    </>
  )
}

/** The request that waits longest, above the message field. It never takes the keyboard. */
function Requests({ chat, asks }: { chat: Chat; asks: TalkItem[] }) {
  const which = asks.map((a) => a.request).join('\n')
  const [calm, setCalm] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setCalm(which), CALM)
    return () => clearTimeout(timer)
  }, [which])
  const ask = asks[0]
  if (!ask) return null
  return <Request key={ask.request} chat={chat} ask={ask} ready={calm === which} after={asks.length - 1} />
}

/** What the user has filled in: words for a refusal, and for each question what was picked or written. */
type Filled = { words: string; picks: Record<number, string[]>; own: Record<number, string> }
const EMPTY: Filled = { words: '', picks: {}, own: {} }

function Request({ chat, ask, ready, after }: { chat: Chat; ask: TalkItem; ready: boolean; after: number }) {
  const box = useRef<HTMLDivElement>(null)
  const draft = `${chat.key} ${ask.request}`
  const [filled, fill] = useDraft(draft, EMPTY)
  const { questions } = ask
  // When it goes while the keyboard is in it, the message field gets that.
  useLayoutEffect(() => {
    const here = box.current!
    return () => {
      if (here.contains(document.activeElement)) requestAnimationFrame(() => terminals.focus())
    }
  }, [])
  const given = questions?.map(({ many }, i) => {
    const own = filled.own[i]?.trim()
    const picks = filled.picks[i] ?? []
    return many ? [...picks, ...(own ? [own] : [])] : (own || picks[0]) ?? ''
  })
  const answer = async (allow: boolean) => {
    box.current?.parentElement?.querySelector<HTMLElement>('.say')?.focus()
    const words = !allow && filled.words.trim()
    const answers = allow && questions && Object.fromEntries(questions.map((q, i) => [q.question, given![i]!]))
    if (await answerRequest({ chat: chat.id, request: ask.request!, allow, ...(words && { words }), ...(answers && { answers }) })) setDraft(draft, undefined)
  }
  return (
    <div ref={box} className="request" role="alertdialog" aria-label="Claude Code asks">
      <h2>
        <span className="mark needs" />
        {questions ? 'Claude Code asks you' : <span>{ask.helper ? 'A helper of Claude Code' : 'Claude Code'} wants to use <b>{plain(ask.tool ?? 'a tool')}</b></span>}
        {after > 0 && <span className="after">{after} more after this</span>}
      </h2>
      <div className="asked">
        {questions ? (
          questions.map((q, i) => {
            const picks = filled.picks[i] ?? []
            const pick = (label: string) =>
              q.many
                ? fill({ ...filled, picks: { ...filled.picks, [i]: picks.includes(label) ? picks.filter((p) => p !== label) : [...picks, label] } })
                : fill({ ...filled, picks: { ...filled.picks, [i]: [label] }, own: { ...filled.own, [i]: '' } })
            return (
              <fieldset key={i}>
                <legend>{plain(q.question)}</legend>
                {q.options.map(({ label, description }, j) => (
                  <label key={j}>
                    <input type={q.many ? 'checkbox' : 'radio'} name={`${draft} ${i}`} checked={picks.includes(label)} onChange={() => pick(label)} />
                    <span>
                      {plain(label)}
                      {description && <small>{plain(description)}</small>}
                    </span>
                  </label>
                ))}
                <input
                  type="text"
                  className="own"
                  placeholder={q.many ? 'Something else as well' : 'Something else'}
                  aria-label={`Your own answer to: ${plain(q.question)}`}
                  value={filled.own[i] ?? ''}
                  onChange={(e) => fill({ ...filled, own: { ...filled.own, [i]: e.target.value }, ...(!q.many && { picks: { ...filled.picks, [i]: [] } }) })}
                />
              </fieldset>
            )
          })
        ) : (
          <pre aria-label="What it would be given" tabIndex={0}>{plain(ask.input ?? '')}</pre>
        )}
      </div>
      {ask.cut && <p className="cut">Not all of it is shown: it is too long. If you allow it, you also allow the part that you do not see.</p>}
      <div className="acts">
        {!questions && (
          <input type="text" className="own" placeholder="Words for a refusal, if you like" aria-label="Words for a refusal" value={filled.words} onChange={(e) => fill({ ...filled, words: e.target.value })} />
        )}
        <button type="button" className="btn" disabled={!ready} onClick={() => void answer(false)}>
          {questions ? 'Do not answer' : 'Refuse'}
        </button>
        <button type="button" className="btn primary" disabled={!ready || !!given?.some((g) => !g.length)} onClick={() => void answer(true)}>
          {questions ? 'Answer' : 'Allow'}
        </button>
      </div>
    </div>
  )
}

function Field({ chat, asked, room }: { chat: Chat; asked: boolean; room: React.RefObject<HTMLDivElement | null> }) {
  const [text, type] = useDraft(chat.key, '')
  const works = chat.status === 'working'
  const field = useRef<HTMLTextAreaElement>(null)
  // A text that was kept goes on at its end.
  useLayoutEffect(() => field.current!.setSelectionRange(text.length, text.length), [])
  return (
    <div className="field">
      <textarea
        ref={field}
        className="say"
        rows={1}
        value={text}
        placeholder="Message to Claude Code"
        aria-label="Message to Claude Code"
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          // These belong to the input method while it puts a word together.
          if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (!e.repeat) void sendMessage(chat)
          } else if (e.key === 'Escape' && works) {
            e.preventDefault()
            void interrupt(chat.id)
          } else if (e.key === 'PageUp' || e.key === 'PageDown') {
            e.preventDefault()
            const el = room.current!
            el.scrollTop += (e.key === 'PageUp' ? -0.9 : 0.9) * el.clientHeight
          }
        }}
      />
      {(works || asked) && (
        <button type="button" className="btn stop" title={works ? 'Stop (Esc)' : 'Refuses what is asked, and stops'} onClick={() => void interrupt(chat.id).then(() => terminals.focus())}>
          <Icon name="stop" />
          Stop
        </button>
      )}
      <button type="button" className="btn primary" disabled={!text.trim()} title="Send (Enter)" onClick={() => void sendMessage(chat).then(() => terminals.focus())}>
        Send
      </button>
    </div>
  )
}
