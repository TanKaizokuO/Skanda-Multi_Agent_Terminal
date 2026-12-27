/** The keys of docs/LOOK.md. Every other key reaches the shell. */
import { closeChat, closeOverlays, copySelection, newChat, pasteClipboard, step, toggleSidebar } from './actions'
import { get, set } from './store'

export const mac = window.app.platform === 'darwin'

export const KEYS = {
  newChat: mac ? '⌘N' : 'Ctrl+Shift+N',
  switcher: mac ? '⌘K' : 'Ctrl+Shift+K',
  sidebar: mac ? '⌘B' : 'Ctrl+Shift+B',
  close: mac ? '⌘W' : 'Ctrl+Shift+W',
}

export function installKeys(): void {
  window.addEventListener(
    'keydown',
    (event) => {
      const action = shortcut(event)
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      action()
    },
    true,
  )
}

function shortcut(event: KeyboardEvent): (() => void) | null {
  const { dialog, menu, details, core, current, connection } = get()
  if (event.key === 'Escape') return dialog || menu || details ? closeOverlays : null
  if (connection.state !== 'connected' || !core?.mainFolder) return null
  if (event.ctrlKey && event.key === 'Tab') return dialog ? null : () => step(event.shiftKey ? -1 : 1)
  const held = mac
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    : event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
  if (!held) return null
  // Letters follow the keyboard's layout; layouts without Latin letters fall back to the key's place.
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace('Key', '').toLowerCase()
  if (letter === 'k') {
    return dialog?.type === 'switcher'
      ? closeOverlays
      : dialog
        ? null
        : () => set({ dialog: { type: 'switcher' }, menu: null, details: false })
  }
  if (dialog) return null
  if (letter === 'n') return () => void newChat()
  if (letter === 'b') return toggleSidebar
  if (letter === 'w') return () => current !== null && closeChat(current)
  // On macOS the system's own copy and paste already do this.
  if (mac || !inTerminal(event.target)) return null
  if (letter === 'c') return copySelection
  if (letter === 'v') return pasteClipboard
  return null
}

const inTerminal = (target: EventTarget | null): boolean =>
  !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) ||
  target.classList.contains('xterm-helper-textarea')
