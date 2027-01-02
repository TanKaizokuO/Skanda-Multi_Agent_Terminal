/** Only web links may leave the app. */
export function webLink(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 4096) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

/**
 * What was typed in the address line of a browser pane, as a whole address. Null when it is none that opens there:
 * only http and https do. Nothing is searched for, as that would send what was typed to somebody.
 */
export function address(typed: unknown): string | null {
  if (typeof typed !== 'string') return null
  const text = typed.trim()
  if (/^https?:\/\//i.test(text)) return webLink(text)
  const host = /^(\[[\da-f:.]+\]|[^\s/:?#@\\]+)(?=$|[/?#]|:\d{1,5}(?:$|[/?#]))/i.exec(text)?.[1]
  if (!host || !/^localhost$|\.|^\[/i.test(host)) return null
  // On this computer and in the local network there is hardly ever a certificate.
  const near = /^(localhost|.+\.(localhost|local)|\[.+\]|[\d.]+)$/i.test(host)
  return webLink(`${near ? 'http' : 'https'}://${text}`)
}
