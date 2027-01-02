/** Fonts of the computer for the terminal. The bundled one is there whatever happens. */

const FALLBACKS = ['serif', 'sans-serif', 'monospace']

/** A name as a CSS family, with nothing in it that could end the quotes. */
export const family = (name: string): string => `"${name.replace(/["\\\p{Cc}]/gu, '').slice(0, 100)}"`

let pen: CanvasRenderingContext2D | null = null

function width(font: string, text: string): number {
  pen ??= document.createElement('canvas').getContext('2d')!
  pen.font = `72px ${font}`
  return pen.measureText(text).width
}

/**
 * Why a font cannot be used, or null when it can. The browser draws an unknown name with the next font in the list
 * and says nothing, so an installed one is told by measuring: it differs from at least one of the fallbacks.
 */
export function fontTrouble(name: string): 'missing' | 'proportional' | null {
  const sample = 'mmmmiiiiWW@0Og'
  if (FALLBACKS.every((other) => width(`${family(name)}, ${other}`, sample) === width(other, sample))) return 'missing'
  return width(`${family(name)}, serif`, 'iiiiiiii') === width(`${family(name)}, serif`, 'WWWWWWWW') ? null : 'proportional'
}

type Local = { queryLocalFonts?(): Promise<{ family: string }[]> }

/** The installed monospace fonts, by family. Empty where the browser cannot list them; the user then types a name. */
export async function monospaceFonts(): Promise<string[]> {
  try {
    const all = (await (window as unknown as Local).queryLocalFonts?.()) ?? []
    return [...new Set(all.map((f) => f.family))].filter((name) => !fontTrouble(name)).sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}
