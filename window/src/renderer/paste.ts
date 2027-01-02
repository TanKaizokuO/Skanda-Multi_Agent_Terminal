/** Pasted text without the escape character, which could end a paste early and run what follows. */
export const cleanPaste = (text: string): string => text.replaceAll('\x1b', '')

/** How many lines a paste would run at once in a shell that did not ask to be told about pastes. */
export const pastedLines = (text: string): number => text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length

/**
 * A path as one argument of the shell, or null when it cannot be typed safely: a line break or another control
 * character in a name could run a command.
 */
export function quotePath(path: string, platform: NodeJS.Platform): string | null {
  if (/\p{Cc}/u.test(path)) return null
  // A quote and a backslash are put outside the single quotes, which sh, bash, zsh and fish all read alike.
  if (platform !== 'win32') return `'${path.replace(/['\\]/g, "'\\$&'")}'`
  // PowerShell and cmd cannot be told apart from here. Both read double quotes, but PowerShell expands `$` and
  // backticks inside them, and takes curly double quotes for plain ones.
  if (!/[$`"\u201c-\u201e]/.test(path)) return `"${path}"`
  // Single quotes keep those as they are in PowerShell. cmd does not know them, so what it would act on is refused.
  return /[&|<>^]/.test(path) ? null : `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`
}

/**
 * The text a program asks to have on the clipboard, from what follows `52;` in OSC 52: `c;<base64>`, or
 * `;<base64>` as tmux writes it. Null for anything else: a question, another selection, or more than 1 MiB.
 */
export function copiedText(data: string): string | null {
  const [, to, encoded] = /^([^;]*);([A-Za-z0-9+/=]+)$/.exec(data) ?? []
  if (encoded === undefined || (to && !to.includes('c'))) return null
  try {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    return bytes.length > 1 << 20 ? null : new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}
