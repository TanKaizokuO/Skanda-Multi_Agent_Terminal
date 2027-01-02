/**
 * What a file is. Its first bytes decide, and its name only what they cannot: a picture
 * with a wrong ending is still a picture. No page or disk here.
 */
export type Kind = 'text' | 'svg' | 'html' | 'mermaid' | 'image' | 'pdf'

/** Named as a picture or PDF, so that one that is neither is called broken. */
export const media = (name: string): boolean => /\.(png|jpe?g|gif|webp|avif|pdf)$/i.test(name)

const letters = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))

function picture(head: Uint8Array): string | null {
  if (letters(head, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (letters(head, 0, 3) === '\xff\xd8\xff') return 'image/jpeg'
  if (/^GIF8[79]a$/.test(letters(head, 0, 6))) return 'image/gif'
  if (letters(head, 0, 4) === 'RIFF' && letters(head, 8, 12) === 'WEBP') return 'image/webp'
  // The kinds of file it says it can be read as, one of which is AVIF.
  if (letters(head, 4, 8) === 'ftyp' && /^(.{4})*?avi[fs]/s.test(letters(head, 8, Math.min(64, number(head, 0, 4))))) return 'image/avif'
  return null
}

/** What may stand before the first element: space, a declaration, a comment, the document type of an SVG. */
const BEFORE = [/\s+/y, /<\?[^]*?\?>/y, /<!--[^]*?-->/y, /<!doctype\s+svg[^[>]*(?:\[[^\]]*\]\s*)?>/iy]

/** `html` or `svg` when the text begins as one. Step by step, as one expression for all of it could take for ever. */
function firstElement(text: string): string | undefined {
  let at = 0
  const skipped = () =>
    BEFORE.some((part) => {
      part.lastIndex = at
      const end = part.test(text) ? part.lastIndex : at
      const moved = end > at
      at = end
      return moved
    })
  while (skipped());
  return /^<(?:!doctype\s+)?(html|svg)[\s>]/i.exec(text.slice(at))?.[1]?.toLowerCase()
}

export function kindOf(head: Uint8Array, name: string): { kind: Kind; mime?: string } {
  const mime = picture(head)
  if (mime) return { kind: 'image', mime }
  // Readers take a PDF with something before it.
  if (letters(head, 0, 1024).includes('%PDF-')) return { kind: 'pdf', mime: 'application/pdf' }
  const text = new TextDecoder().decode(head)
  const first = firstElement(text)
  if (first) return { kind: first as 'svg' | 'html' }
  if (/\.svg$/i.test(name)) return { kind: 'svg' }
  if (/\.x?html?$/i.test(name)) return { kind: 'html' }
  if (/\.(mmd|mermaid)$/i.test(name)) return { kind: 'mermaid' }
  return { kind: 'text' }
}

function number(bytes: Uint8Array, at: number, size: number, little = false): number {
  let value = 0
  for (let i = 0; i < size; i++) value = value * 256 + (bytes[little ? at + size - 1 - i : at + i] ?? 0)
  return value
}

/** Width and height as a picture says them itself, to know them before it is decoded. Null when they are not found. */
export function dimensions(bytes: Uint8Array, mime: string): [number, number] | null {
  switch (mime) {
    case 'image/png':
      return [number(bytes, 16, 4), number(bytes, 20, 4)]
    case 'image/gif':
      return [number(bytes, 6, 2, true), number(bytes, 8, 2, true)]
    case 'image/webp': {
      const form = letters(bytes, 12, 16)
      if (form === 'VP8X') return [number(bytes, 24, 3, true) + 1, number(bytes, 27, 3, true) + 1]
      if (form === 'VP8L') {
        const bits = number(bytes, 21, 4, true)
        return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
      }
      return [number(bytes, 26, 2, true) & 0x3fff, number(bytes, 28, 2, true) & 0x3fff]
    }
    case 'image/jpeg':
      for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff; ) {
        const mark = bytes[at + 1]!
        // A start of frame; the three left out are tables.
        if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return [number(bytes, at + 7, 2), number(bytes, at + 5, 2)]
        // Bytes that only fill up, which may stand before a mark.
        at += mark === 0xff ? 1 : 2 + number(bytes, at + 2, 2)
      }
      return null
    case 'image/avif': {
      // Each part of the picture has a box with its size; the whole has the largest.
      let most: [number, number] | null = null
      for (let at = 0; at < Math.min(bytes.length, 1 << 16); at++) {
        if (bytes[at] !== 0x69 || letters(bytes, at, at + 4) !== 'ispe') continue
        const size: [number, number] = [number(bytes, at + 8, 4), number(bytes, at + 12, 4)]
        if (!most || size[0] * size[1] > most[0] * most[1]) most = size
      }
      return most
    }
    default:
      return null
  }
}
