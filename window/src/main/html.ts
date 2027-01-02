/**
 * HTML files of the user, shown in a frame of the page. They are not trusted: each is
 * served once, at an address nobody can guess, under a policy of its own that runs no
 * script and loads nothing. The page's policy allows this frame and no other.
 */
import { randomUUID } from 'node:crypto'

const ADDRESS = 'app://shown/'

/** `sandbox` without exceptions: no scripts, forms, popups or downloads, and an origin that shares nothing. */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; sandbox"

/** For the workers that read PDFs and draw diagrams: their own files and WebAssembly, no `eval`, no other place. */
export const WORKER_POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'"

/** Waiting for their frame to ask. */
const waiting = new Map<string, string>()
/** More than the panes can ask for at once: older ones were given up. */
const MOST = 8

export function showHtml(text: string): string {
  const url = ADDRESS + randomUUID()
  waiting.set(url, text)
  for (const old of [...waiting.keys()].slice(0, -MOST)) waiting.delete(old)
  return url
}

export const isShown = (url: string): boolean => waiting.has(url)

export function htmlAt(url: string): Response {
  const text = waiting.get(url)
  waiting.delete(url)
  if (text === undefined) return new Response(null, { status: 404 })
  return new Response(text, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': POLICY,
      'Referrer-Policy': 'no-referrer',
      'X-DNS-Prefetch-Control': 'off',
      'Cache-Control': 'no-store',
    },
  })
}

/**
 * The path for the system to open, when what really stands there is named as HTML: what
 * opens a file goes by its name, and a link could lead to a program.
 */
export function browserFile(real: string): string | null {
  // Windows gives real places in a form that its own programs do not take.
  const path = real.replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '')
  return /\.x?html?$/i.test(path) ? path : null
}
