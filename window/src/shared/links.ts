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
