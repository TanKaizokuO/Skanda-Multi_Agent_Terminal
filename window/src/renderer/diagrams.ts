/** Asks the worker that draws Mermaid diagrams, which is there only while one is wanted. */
export type Drawing = { svg: string } | { problem: string }

/** A diagram that takes longer is given up, and the worker with it. */
const PATIENCE = 15_000
/** Without a diagram to draw for this long, the worker and its memory go. */
const REST = 30_000

type Job = { source: string; dark: boolean; done(drawing: Drawing): void }

const jobs: Job[] = []
let worker: Worker | null = null
let busy = false
let asked = 0
let rest = 0

function stop(): void {
  worker?.terminate()
  worker = null
}

/** One at a time, so that a slow one is known and only it is given up. */
function next(): void {
  const job = jobs.shift()
  busy = !!job
  if (!job) return void (rest = window.setTimeout(stop, REST))
  const id = ++asked
  const own = (worker ??= new Worker(new URL('./diagrams.worker.ts', import.meta.url), { type: 'module' }))
  const end = (drawing: Drawing) => {
    clearTimeout(late)
    own.onmessage = own.onerror = null
    job.done(drawing)
    next()
  }
  const late = window.setTimeout(() => {
    stop()
    end({ problem: 'It takes too long to draw.' })
  }, PATIENCE)
  own.onmessage = ({ data }: MessageEvent<{ id: number; drawing: Drawing }>) => {
    if (data.id === id) end(data.drawing)
  }
  own.onerror = () => {
    stop()
    end({ problem: 'Mermaid stopped while it drew this.' })
  }
  own.postMessage({ id, source: job.source, dark: job.dark })
}

/** Gives the picture of a diagram, or why there is none, to `done`. The returned function gives the wish up. */
export function draw(source: string, dark: boolean, done: (drawing: Drawing) => void): () => void {
  let wanted = true
  const job = { source, dark, done: (drawing: Drawing) => wanted && done(drawing) }
  jobs.push(job)
  clearTimeout(rest)
  if (!busy) next()
  return () => {
    wanted = false
    const at = jobs.indexOf(job)
    if (at >= 0) jobs.splice(at, 1)
  }
}
