/**
 * A PDF, drawn by pdf.js. Its workers and data are the app's own files. Scripts, forms and XFA in it stay off,
 * and a web link goes to the system browser like any other.
 */
import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask } from 'pdfjs-dist'
import rendererUrl from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { finders, places } from '../documents'
import { mac } from '../keys'
import { Icon } from './Icon'
import { Bar, useKeyboard, useWheel, zoomKey } from './Viewing'

GlobalWorkerOptions.workerSrc = new URL(workerUrl, document.baseURI).href
GlobalWorkerOptions.rendererSrc = new URL(rendererUrl, document.baseURI).href
const DATA = new URL('assets/pdf/', document.baseURI).href

/** The page on screen, the point of it at the top left, and the zoom: a number, or 'auto' for the width of the pane. */
type Place = { page: number; left: number; top: number; zoom: string }
type Parts = { bus: EventBus; links: PDFLinkService; finder: PDFFindController; viewer: PDFViewer }

const SMALLEST = 0.1
const LARGEST = 10

export default function Pdf({ path, blob }: { path: string; blob: Blob }) {
  const box = useRef<HTMLDivElement>(null)
  const parts = useRef<Parts>(null)
  const input = useRef<HTMLInputElement>(null)
  const [pages, setPages] = useState({ at: 1, count: 0 })
  const [scale, setScale] = useState(1)
  const [problem, setProblem] = useState<string | null>(null)
  const [query, setQuery] = useState<string | null>(null)
  const [found, setFound] = useState({ current: 0, total: 0 })
  useKeyboard(box)

  useEffect(() => {
    const container = box.current!
    const bus = new EventBus()
    const links = new PDFLinkService({ eventBus: bus })
    const finder = new PDFFindController({ linkService: links, eventBus: bus })
    const viewer = new PDFViewer({
      container,
      viewer: container.firstElementChild as HTMLDivElement,
      eventBus: bus,
      linkService: links,
      findController: finder,
      annotationMode: AnnotationMode.ENABLE,
      annotationEditorMode: AnnotationEditorType.DISABLE,
      removePageBorders: true,
      enableAutoLinking: false,
    })
    links.setViewer(viewer)
    parts.current = { bus, links, finder, viewer }
    bus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => setPages((p) => ({ ...p, at: pageNumber })))
    bus.on('scalechanging', ({ scale }: { scale: number }) => setScale(scale))
    bus.on('updateviewarea', ({ location: at }: { location: { pageNumber: number; left: number; top: number } }) => {
      if (viewer.pdfDocument) places.set(path, { page: at.pageNumber, left: at.left, top: at.top, zoom: viewer.currentScaleValue } satisfies Place)
    })
    const count = ({ matchesCount }: { matchesCount: { current: number; total: number } }) => setFound(matchesCount)
    bus.on('updatefindmatchescount', count)
    bus.on('updatefindcontrolstate', count)
    // A pane that changes its width keeps the page as wide as it was asked to be.
    const watch = new ResizeObserver(() => {
      if (viewer.pdfDocument && Number.isNaN(Number(viewer.currentScaleValue))) viewer.currentScaleValue = viewer.currentScaleValue
      viewer.update()
    })
    watch.observe(container)
    const open = () => {
      // At once: what is typed next belongs in the field.
      flushSync(() => setQuery((q) => q ?? ''))
      input.current?.select()
    }
    finders.set(path, open)
    return () => {
      watch.disconnect()
      if (finders.get(path) === open) finders.delete(path)
      // Lets go of every page that is drawn.
      viewer.setDocument(null as never)
      links.setDocument(null)
      viewer.cleanup()
    }
  }, [path])

  useEffect(() => {
    const { bus, links, viewer } = parts.current!
    let gone = false
    let task: PDFDocumentLoadingTask | undefined
    const load = async () => {
      const data = new Uint8Array(await blob.arrayBuffer())
      if (gone) return
      task = getDocument({
        data,
        cMapUrl: `${DATA}cmaps/`,
        standardFontDataUrl: `${DATA}standard_fonts/`,
        wasmUrl: `${DATA}wasm/`,
        iccUrl: `${DATA}iccs/`,
        enableXfa: false,
        maxImageSize: 100_000_000,
        verbosity: 0,
      })
      task.onPassword = () => {
        if (!gone) setProblem('This PDF is locked with a password, and cannot be shown here.')
        void task?.destroy()
      }
      const pdf = await task.promise
      if (gone) return
      const kept = places.get(path) as Place | undefined
      bus.on(
        'pagesinit',
        () => {
          viewer.currentScaleValue = kept?.zoom ?? 'auto'
          if (kept) viewer.scrollPageIntoView({ pageNumber: Math.min(kept.page, pdf.numPages), destArray: [null, { name: 'XYZ' }, kept.left, kept.top, null] as never })
        },
        { once: true } as never,
      )
      viewer.setDocument(pdf)
      links.setDocument(pdf)
      setProblem(null)
      setPages({ at: Math.min(kept?.page ?? 1, pdf.numPages), count: pdf.numPages })
    }
    load().catch(() => {
      if (gone) return
      // The one from before the change would not say that the file is broken now.
      viewer.setDocument(null as never)
      setPages({ at: 1, count: 0 })
      setProblem((why) => why ?? 'This PDF cannot be shown. It may be broken.')
    })
    return () => {
      gone = true
      void task?.destroy()
    }
  }, [path, blob])

  const step = (by: 'in' | 'out' | 'fit' | 'actual') => {
    const viewer = parts.current?.viewer
    if (!viewer?.pdfDocument) return
    const next = Math.min(LARGEST, Math.max(SMALLEST, viewer.currentScale * (by === 'in' ? 1.25 : 0.8)))
    viewer.currentScaleValue = by === 'fit' ? 'auto' : by === 'actual' ? '1' : String(Math.round(next * 100) / 100)
  }
  useWheel(box, step)
  const look = (query: string, type: '' | 'again', findPrevious = false) =>
    parts.current?.bus.dispatch('find', { source: parts.current, type, query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious, matchDiacritics: false })
  const endFind = () => {
    parts.current?.bus.dispatch('findbarclose', { source: parts.current })
    setQuery(null)
    setFound({ current: 0, total: 0 })
    box.current?.focus()
  }

  return (
    <div
      className="look"
      onKeyDown={(e) => {
        const held = (mac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey
        const by = zoomKey(e)
        if (held && e.key.toLowerCase() === 'f') finders.get(path)?.()
        else if (e.key === 'Escape' && query !== null) endFind()
        else if (by) step(by)
        else return
        e.preventDefault()
      }}
    >
      {problem && <p className="none" role="alert">{problem}</p>}
      <div className="room" hidden={!!problem}>
        <div
          ref={box}
          className="viewer pdf"
          tabIndex={0}
          role="document"
          aria-label={`PDF ${path}`}
          onClickCapture={(e) => {
            const url = (e.target as Element).closest('a')?.href
            if (!url || !/^https?:/i.test(url)) return
            e.preventDefault()
            e.stopPropagation()
            window.app.openLink(url)
          }}
          onAuxClickCapture={(e) => e.preventDefault()}
        >
          <div className="pdfViewer" />
        </div>
        {query !== null && (
          <div className="find infile" role="search">
            <Icon name="search" />
            <input
              ref={input}
              value={query}
              placeholder="Find in this PDF"
              aria-label="Find in this PDF"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value)
                look(e.target.value, '')
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                look(query, 'again', e.shiftKey)
              }}
            />
            <span className="count" aria-live="polite">
              {!query ? '' : found.total ? `${found.current} of ${found.total}` : 'None'}
            </span>
            <button type="button" className="iconbtn" title="Previous (Shift+Enter)" aria-label="Previous match" onClick={() => look(query, 'again', true)}>
              <Icon name="up" />
            </button>
            <button type="button" className="iconbtn" title="Next (Enter)" aria-label="Next match" onClick={() => look(query, 'again')}>
              <Icon name="down" />
            </button>
            <button type="button" className="iconbtn" title="Close (Esc)" aria-label="Close find" onClick={endFind}>
              <Icon name="x" />
            </button>
          </div>
        )}
      </div>
      {pages.count > 0 && !problem && (
        <Bar>
          <PageNumber key={pages.at} at={pages.at} count={pages.count} go={(n) => parts.current && (parts.current.viewer.currentPageNumber = n)} />
          <button type="button" title={`Find (${mac ? '⌘' : 'Ctrl+'}F)`} onClick={() => finders.get(path)?.()}>Find</button>
          <button type="button" title="Smaller (-)" aria-label="Smaller" onClick={() => step('out')}>−</button>
          <span aria-live="polite">{Math.round(scale * 100)}%</span>
          <button type="button" title="Bigger (+)" aria-label="Bigger" onClick={() => step('in')}>+</button>
          <button type="button" title="Fit to the pane (0)" onClick={() => step('fit')}>Fit</button>
        </Bar>
      )}
    </div>
  )
}

/** Typed and then sent with Enter; `key` starts it again when another page comes. */
function PageNumber({ at, count, go }: { at: number; count: number; go(page: number): void }) {
  const [text, setText] = useState(String(at))
  return (
    <span className="about">
      Page{' '}
      <input
        value={text}
        inputMode="numeric"
        aria-label="Page"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => setText(String(at))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          const page = Math.round(Number(text))
          if (page >= 1 && page <= count) go(page)
          else setText(String(at))
        }}
      />{' '}
      of {count}
    </span>
  )
}
