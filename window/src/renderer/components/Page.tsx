import { useEffect, useRef, useState } from 'react'
import { address } from '../../shared/links'
import { backToPage, closePane, giveKeyboard, keyboardTo, pageDo, pagePicture } from '../actions'
import { useKey } from '../keys'
import type { Box, Pane } from '../layout'
import { get, subscribe, useView } from '../store'
import { Icon } from './Icon'
import { frame } from './Panes'

const NO_ADDRESS = 'That is not an address that opens here. Only http and https do, such as localhost:3000 or https://example.com.'

/** A web page: its address, who uses it, and the room that the main process fills with the page. */
export function PageFrame({ pane, box, at }: { pane: Pane; box: Box; at: boolean }) {
  const id = pane.type === 'browser' ? pane.page : ''
  const state = useView((v) => v.pages[id])
  const closeKey = useKey('closePane')
  const pickKey = useKey('pick')
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const owner = useView((v) => (state?.chat ? v.core?.chats.find((c) => c.key === state.chat) : undefined))
  const [typed, setTyped] = useState<string | null>(null)
  const [wrong, setWrong] = useState(false)
  const line = useRef<HTMLInputElement>(null)
  const shown = state?.address ?? ''
  // A page that moves on shows where it is, unless the user is writing there.
  useEffect(() => {
    if (document.activeElement !== line.current) setTyped(null)
  }, [shown])
  // Off the screen there is nothing to pick, and Escape would be taken for it.
  useEffect(() => () => pageDo(id, { do: 'pick', on: false }), [id])
  const title = state?.title || 'Web page'
  const look = frame(box, at)
  const act = (action: 'back' | 'forward' | 'reload' | 'halt' | 'tools') => () => pageDo(id, { do: action })
  const go = () => {
    const to = address(typed ?? shown)
    setWrong(!to)
    if (!to) return
    setTyped(null)
    // The page gets the keyboard once it is there.
    line.current?.blur()
    pageDo(id, { do: 'open', address: to })
  }
  const problem = wrong ? NO_ADDRESS : state?.problem
  const open = !!state && !state.blank
  return (
    <section {...look} className={`${look.className} file web`} data-page={id} aria-label={title} onFocus={() => giveKeyboard(pane)}>
      <header onClick={() => keyboardTo(pane)}>
        <span className="nm" title={title}>
          {title}
        </span>
        {state && !owner && chat && (
          <button
            type="button"
            className="btn plain hand"
            title={`The agent in ${chat.title} can then read and use this page, also where you are signed in on it`}
            onClick={(e) => {
              e.stopPropagation()
              pageDo(id, { do: 'hand', chat: chat.id })
            }}
          >
            Let the agent use it
          </button>
        )}
        <button
          type="button"
          className="iconbtn"
          title={`Close pane${at ? ` (${closeKey})` : ''}`}
          aria-label={`Close ${title}`}
          onClick={(e) => {
            e.stopPropagation()
            closePane(pane)
          }}
        >
          <Icon name="x" />
        </button>
      </header>
      <form
        className="address"
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <button type="button" className="iconbtn" title="Back" aria-label="Back" disabled={!state?.back} onClick={act('back')}>
          <Icon name="left" />
        </button>
        <button type="button" className="iconbtn" title="Forward" aria-label="Forward" disabled={!state?.forward} onClick={act('forward')}>
          <Icon name="right" />
        </button>
        <button type="button" className="iconbtn" title={state?.loading ? 'Stop loading' : 'Reload'} aria-label={state?.loading ? 'Stop loading' : 'Reload'} disabled={!state} onClick={act(state?.loading ? 'halt' : 'reload')}>
          <Icon name={state?.loading ? 'x' : 'reload'} />
        </button>
        <input
          ref={line}
          aria-label="Address"
          placeholder="Address, such as localhost:3000"
          value={typed ?? shown}
          autoFocus={at && !state}
          spellCheck={false}
          onChange={(e) => {
            setTyped(e.target.value)
            setWrong(false)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            setTyped(null)
            setWrong(false)
          }}
        />
        <button type="button" className="iconbtn" title="Smaller" aria-label="Smaller" disabled={!state} onClick={() => pageDo(id, { do: 'zoom', by: -1 })}>
          <Icon name="minus" />
        </button>
        <button type="button" className="size" title="Usual size" aria-label="Usual size" disabled={!state} onClick={() => pageDo(id, { do: 'zoom', by: 0 })}>
          {Math.round((state?.zoom ?? 1) * 100)}%
        </button>
        <button type="button" className="iconbtn" title="Bigger" aria-label="Bigger" disabled={!state} onClick={() => pageDo(id, { do: 'zoom', by: 1 })}>
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="iconbtn"
          title={`Pick an element for an agent (${pickKey})`}
          aria-label="Pick an element"
          aria-pressed={!!state?.picking}
          disabled={!open}
          onClick={() => pageDo(id, { do: 'pick', on: !state?.picking })}
        >
          <Icon name="pick" />
        </button>
        <button type="button" className="iconbtn" title="Developer tools, in their own window" aria-label="Developer tools" disabled={!state} onClick={act('tools')}>
          <Icon name="code" />
        </button>
      </form>
      {owner && (
        <div className={`steered${state?.stopped ? ' stopped' : ''}`} role="status">
          {!state?.stopped && <span className={`dot${state?.busy ? ' busy' : ''}`} aria-hidden="true" />}
          <span className="words">
            {state?.stopped ? `Stopped. The agent in ${owner.title} can no longer use this page.` : `The agent in ${owner.title} ${state?.busy ? 'is using' : 'can use'} this page.`}
          </span>
          <button type="button" className={`btn${state?.stopped ? '' : ' primary'}`} onClick={() => pageDo(id, { do: state?.stopped ? 'allow' : 'stop' })}>
            {state?.stopped ? 'Allow again' : 'Stop'}
          </button>
        </div>
      )}
      {state?.picking && (
        <div className="picking" role="status">
          Click an element to put it into the message of an agent. Nothing is sent. Escape ends this.
        </div>
      )}
      {problem && open && (
        <div className="trouble" role="alert">
          <span>{problem}</span>
        </div>
      )}
      <PageBody id={id} open={open}>
        {problem ? <p role="alert">{problem}</p> : !state && <p>Write an address above and press Enter. A page here knows nothing of your usual browser or where you are signed in there, and it cannot reach your chats or files.</p>}
      </PageBody>
    </section>
  )
}

/** What of the app can lie over the panes. */
const OVER = '.scrim, .away, .question, .find, .toast'

/**
 * The room for the page. The page is not part of this document and would cover whatever lies over it, so then it is
 * taken away, and a still picture of it stays here.
 */
function PageBody({ id, open, children }: { id: string; open: boolean; children: React.ReactNode }) {
  const room = useRef<HTMLDivElement>(null)
  const still = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!open) return
    let frame = 0
    /** Where the page is now, as it was last said. */
    let placed = ''
    let leaving = false
    const place = (box: { x: number; y: number; width: number; height: number } | null) => {
      const next = box ? JSON.stringify(box) : ''
      if (next === placed) return
      const back = !placed
      placed = next
      pageDo(id, { do: 'place', box })
      if (back) backToPage()
    }
    const look = () => {
      frame = 0
      const r = room.current!.getBoundingClientRect()
      const [x, y] = [Math.round(r.left), Math.round(r.top)]
      const box = { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y }
      const covered =
        get().dragged ||
        [...document.querySelectorAll(OVER)].some((over) => {
          const o = over.getBoundingClientRect()
          return o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top
        })
      if (box.width < 1 || box.height < 1) return place(null)
      if (!covered) {
        leaving = false
        return place(box)
      }
      if (!placed || leaving) return
      leaving = true
      void pagePicture(id)
        .then((picture) => (picture ? createImageBitmap(new Blob([picture as Uint8Array<ArrayBuffer>])) : null))
        .catch(() => null)
        .then((picture) => {
          const canvas = still.current
          if (!leaving || !canvas) return
          leaving = false
          canvas.hidden = !picture
          if (picture) {
            canvas.width = picture.width
            canvas.height = picture.height
            canvas.style.width = `${box.width}px`
            canvas.getContext('2d')!.drawImage(picture, 0, 0)
          }
          place(null)
        })
    }
    const soon = () => void (frame ||= requestAnimationFrame(look))
    soon()
    const stop = subscribe(soon)
    const size = new ResizeObserver(soon)
    size.observe(room.current!)
    window.addEventListener('resize', soon)
    return () => {
      cancelAnimationFrame(frame)
      stop()
      size.disconnect()
      window.removeEventListener('resize', soon)
      leaving = false
      if (placed) pageDo(id, { do: 'place', box: null })
      if (still.current) still.current.hidden = true
    }
  }, [id, open])
  return (
    <div className="pagebody" ref={room}>
      <canvas ref={still} hidden aria-hidden="true" />
      {!open && children}
    </div>
  )
}
