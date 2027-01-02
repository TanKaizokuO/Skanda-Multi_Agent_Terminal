/**
 * An HTML file as a page that only shows: no scripts, no network, no links. The frame gets its text
 * from the main process, as only an answer of its own can carry a policy that is not the app's.
 */
import { useEffect, useRef, useState } from 'react'
import { toast } from '../actions'
import { explain } from '../documents'
import { Bar, useKeyboard } from './Viewing'

/**
 * Makes every link one for a new window, which the sandbox does not open. The policies stop any other link
 * as well, but then the browser would show an error in place of the file. What <link> names is never loaded, but the
 * browser would look up its host, or connect to it, which no policy covers.
 */
function stillLinks(source: string): string {
  // Only read: a document from here runs and loads nothing.
  const page = new DOMParser().parseFromString(source, 'text/html')
  const still = (part: Document | DocumentFragment): void => {
    for (const link of part.querySelectorAll('link')) link.remove()
    for (const link of part.querySelectorAll('[target]')) link.removeAttribute('target')
    // These can become a part of the page without a script.
    for (const more of part.querySelectorAll('template')) still(more.content)
  }
  still(page)
  const base = page.createElement('base')
  base.target = '_blank'
  page.head.prepend(base)
  const kind = page.doctype ? new XMLSerializer().serializeToString(page.doctype) : ''
  return `${kind}${page.documentElement.outerHTML}`
}

export default function Html({ root, path, source }: { root: string; path: string; source: string }) {
  const [url, setUrl] = useState<string>()
  const frame = useRef<HTMLIFrameElement>(null)
  const empty = !source.trim()
  useKeyboard(frame, !!url)
  useEffect(() => {
    if (empty) return
    let gone = false
    void window.app.showHtml(stillLinks(source)).then((next) => !gone && setUrl(next))
    return () => void (gone = true)
  }, [source, empty])

  const open = async () => {
    const reply = await window.app.openInBrowser(root, path)
    if (!reply.ok) toast(explain(reply))
  }
  return (
    <div className="look">
      {empty && <p className="none">This file is empty.</p>}
      <div className="room">{url && !empty && <iframe ref={frame} className="viewer" sandbox="" src={url} title={`Page ${path}`} tabIndex={0} />}</div>
      <Bar about="Shown without scripts and network">
        {/\.x?html?$/i.test(path) && (
          <button type="button" onClick={() => void open()}>
            Open in browser
          </button>
        )}
      </Bar>
    </div>
  )
}
