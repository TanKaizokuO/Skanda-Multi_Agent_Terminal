/** Mermaid diagrams: a whole file, or a block of a Markdown page. Drawn as SVG, and shown only as a picture of it. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { draw, type Drawing } from '../diagrams'
import Picture from './Picture'

const dark = matchMedia('(prefers-color-scheme: dark)')
const onTheme = (changed: () => void) => {
  dark.addEventListener('change', changed)
  return () => dark.removeEventListener('change', changed)
}

/** The last drawing stays until the next one is there. */
function useDrawing(source: string): Drawing | null {
  const night = useSyncExternalStore(onTheme, () => dark.matches)
  const [drawing, setDrawing] = useState<Drawing | null>(null)
  useEffect(() => draw(source, night, setDrawing), [source, night])
  return drawing
}

const Broken = ({ problem, source }: { problem: string; source: string }) => (
  <>
    <p className="why" role="alert">{`This diagram cannot be drawn. ${problem}`}</p>
    <pre>
      <code>{source}</code>
    </pre>
  </>
)

export default function Diagram({ path, source }: { path: string; source: string }) {
  const drawing = useDrawing(source)
  if (!drawing) return <p className="none">Drawing…</p>
  if ('svg' in drawing) return <Picture path={path} source={drawing.svg} ground={false} />
  return (
    <div className="rendered" tabIndex={0} role="document">
      <div className="diagram">
        <Broken problem={drawing.problem} source={source} />
      </div>
    </div>
  )
}

export function Block({ source }: { source: string }) {
  const drawing = useDrawing(source)
  const svg = drawing && 'svg' in drawing ? drawing.svg : null
  const url = useMemo(() => svg && URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), [svg])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  const [failed, setFailed] = useState<string | null>(null)
  if (drawing && 'problem' in drawing) return <div className="diagram"><Broken problem={drawing.problem} source={source} /></div>
  if (url && url === failed) return <div className="diagram"><Broken problem="Its drawing cannot be shown." source={source} /></div>
  return (
    <div className="diagram">
      {url ? <img src={url} alt={`Diagram: ${source.trim().slice(0, 200)}`} draggable={false} onError={() => setFailed(url)} /> : <pre><code>{source}</code></pre>}
    </div>
  )
}
