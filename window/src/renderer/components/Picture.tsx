/**
 * A picture, also an SVG or a drawn diagram. Each is shown only as an <img>, where an
 * SVG runs no script, loads nothing and follows no link.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { places } from '../documents'
import { dimensions } from '../kinds'
import { Bar, useKeyboard, useWheel, zoomKey } from './Viewing'

/** Decoded, a dot takes four bytes. */
const MOST_DOTS = 100_000_000
/** The longest side on screen, whatever the zoom. */
const LONGEST = 30_000
const SMALLEST = 0.05
const LARGEST = 32

type Shown = { url: string; width: number; height: number; damaged: boolean }

/** Decodes it out of sight first, so that the one on screen stays until the next is there. */
async function decode(blob: Blob, url: string): Promise<Shown | string> {
  const size = blob.type === 'image/svg+xml' ? null : dimensions(new Uint8Array(await blob.arrayBuffer()), blob.type)
  if (size && size[0] * size[1] > MOST_DOTS) return `This picture is too large to be shown: ${size[0]} × ${size[1]} dots.`
  const image = new Image()
  image.src = url
  const whole = await image.decode().then(() => true, () => false)
  // One that is cut off still has its size, and the part that is there.
  if (!image.naturalWidth && !(whole && blob.type === 'image/svg+xml')) return 'This picture cannot be shown. It may be broken.'
  return { url, width: image.naturalWidth || 300, height: image.naturalHeight || 150, damaged: !whole }
}

export default function Picture({ path, blob, source, ground = true }: { path: string; blob?: Blob; source?: string; ground?: boolean }) {
  const file = useMemo(() => blob ?? new Blob([source ?? ''], { type: 'image/svg+xml' }), [blob, source])
  const [shown, setShown] = useState<Shown | string | null>(null)
  /** Null fits it to the pane. */
  const [zoom, setZoom] = useState<number | null>(() => (places.get(path) as number | undefined) ?? null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const viewer = useRef<HTMLDivElement>(null)
  useKeyboard(viewer)

  useEffect(() => {
    let gone = false
    const url = URL.createObjectURL(file)
    void decode(file, url).then((next) => !gone && setShown(next))
    return () => {
      gone = true
      // The picture on screen is decoded already, and the next one takes its place.
      URL.revokeObjectURL(url)
    }
  }, [file])
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => entry && setRoom({ width: entry.contentRect.width, height: entry.contentRect.height }))
    watch.observe(viewer.current!)
    return () => watch.disconnect()
  }, [])

  const picture = typeof shown === 'object' ? shown : null
  const fit = picture ? Math.min(1, room.width / picture.width, room.height / picture.height) : 1
  const most = picture ? Math.min(LARGEST, LONGEST / Math.max(picture.width, picture.height)) : LARGEST
  const scale = Math.min(zoom ?? fit, most)

  // What is in the middle stays there.
  const before = useRef(scale)
  useLayoutEffect(() => {
    const box = viewer.current!
    const by = scale / before.current
    before.current = scale
    if (!Number.isFinite(by) || by === 1) return
    box.scrollLeft = (box.scrollLeft + box.clientWidth / 2) * by - box.clientWidth / 2
    box.scrollTop = (box.scrollTop + box.clientHeight / 2) * by - box.clientHeight / 2
  }, [scale])

  const to = (next: number | null) => {
    if (next === null) places.delete(path)
    else places.set(path, next)
    setZoom(next)
  }
  const step = (by: 'in' | 'out' | 'fit' | 'actual') =>
    to(by === 'fit' ? null : by === 'actual' ? 1 : Math.min(most, Math.max(Math.min(SMALLEST, fit), scale * (by === 'in' ? 1.25 : 0.8))))
  useWheel(viewer, step)

  return (
    <div
      className="look"
      onKeyDown={(e) => {
        const by = zoomKey(e)
        if (!by || !picture) return
        e.preventDefault()
        step(by)
      }}
    >
      {typeof shown === 'string' && <p className="none" role="alert">{shown}</p>}
      {picture?.damaged && <p className="none" role="alert">This picture is damaged, so a part of it may be missing.</p>}
      <div className="room">
        <div ref={viewer} className={`viewer picture${ground ? ' ground' : ''}`} tabIndex={0} role="group" aria-label={`Picture ${path}`}>
          {picture && room.width > 0 && <img src={picture.url} alt="" draggable={false} style={{ width: picture.width * scale, height: picture.height * scale }} />}
        </div>
      </div>
      {picture && (
        <Bar about={`${picture.width} × ${picture.height}`}>
          <button type="button" title="Smaller (-)" aria-label="Smaller" onClick={() => step('out')}>−</button>
          <span aria-live="polite">{Math.round(scale * 100)}%</span>
          <button type="button" title="Bigger (+)" aria-label="Bigger" onClick={() => step('in')}>+</button>
          <button type="button" title="Fit to the pane (0)" aria-pressed={zoom === null} onClick={() => step('fit')}>Fit</button>
          <button type="button" title="Actual size (1)" aria-pressed={zoom === 1} onClick={() => step('actual')}>Actual size</button>
        </Bar>
      )}
    </div>
  )
}
