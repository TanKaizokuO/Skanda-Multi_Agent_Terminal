/** Draws Mermaid diagrams as SVG text, away from the page: a large one does not hold up the window, and it has no document to touch. */
import mermaid from 'mermaid'
import type { Drawing } from './diagrams'

/** Longer texts are refused, as Mermaid itself does by default. */
const LONGEST = 50_000

addEventListener('message', async ({ data }: MessageEvent<{ id: number; source: string; dark: boolean }>) => {
  const { id, source, dark } = data
  let drawing: Drawing
  try {
    if (source.length > LONGEST) throw new Error('It is longer than 50,000 characters.')
    // `strict` may not be changed by a diagram. It draws labels as SVG text, never as HTML.
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', maxTextSize: LONGEST })
    const { svg, width, height } = await mermaid.render('diagram', source)
    // As a picture it needs a size of its own.
    drawing = { svg: svg.replace('width="100%"', `width="${width}" height="${height}"`) }
  } catch (error) {
    drawing = { problem: (error as Error).message || 'Mermaid cannot read it.' }
  }
  postMessage({ id, drawing })
})
