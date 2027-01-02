/** Which keys pressed in a web page belong to the app. */

/** As Electron's `Input`. */
type Pressed = { key: string; code: string; control: boolean; shift: boolean; alt: boolean; meta: boolean }
/** The letters that do something in the app, and the number of tabs that a digit can go to. */
export type Owned = { letters: string; tabs: number }

/**
 * `app`: the app's page has to see it. The others change the size of the page, as they change that of the text
 * elsewhere. The arrows stay with the page, which selects text with them, as in a file.
 */
export function ownKey({ key, code, control, shift, alt, meta }: Pressed, { letters, tabs }: Owned, mac: boolean): 'app' | 'bigger' | 'smaller' | 'usual' | null {
  if (control && !alt && !meta && key === 'Tab') return 'app'
  if (control && !shift && !alt && !meta && (key === 'PageUp' || key === 'PageDown')) return tabs > 1 ? 'app' : null
  if (alt || (mac ? !meta || control : !control || meta)) return null
  if (key === '+' || key === '=') return 'bigger'
  if (!shift && key === '-') return 'smaller'
  if (!shift && code === 'Digit0') return 'usual'
  if (!shift && key === ',') return 'app'
  const digit = Number(/^Digit([1-9])$/.exec(code)?.[1])
  if (digit && !shift) return digit <= tabs ? 'app' : null
  if (shift === mac) return null
  const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : code.replace('Key', '').toLowerCase()
  return letter.length === 1 && letters.includes(letter) ? 'app' : null
}
