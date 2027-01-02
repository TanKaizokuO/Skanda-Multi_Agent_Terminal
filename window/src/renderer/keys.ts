/** The keys of docs/LOOK.md. Every other key reaches the shell. */
import { changeViewHere, closeChat, closeFind, closeOverlays, closePane, copySelection, goToward, isSplit, goToWeb, newChat, newHere, nextPane, nudgePane, openFind, openSwitcher, pasteClipboard, pickElement, reopen, select, setFontSize, splitPane, step, stopPicking, toggleFiles, toggleSidebar } from './actions'
import { mates } from './groups'
import type { Side } from './layout'
import { get, set, subscribe, useView, type ActionId } from './store'
import { FONT_SIZE } from './theme'

export const mac = window.app.platform === 'darwin'

/** Letters the user can change. They are always held with Ctrl+Shift, or ⌘ on macOS. */
export const ACTIONS = [
  { id: 'newChat', name: 'New chat', letter: 'n', run: () => void newChat() },
  { id: 'newHere', name: 'New chat in this folder', letter: 'd', run: () => void newHere() },
  { id: 'switcher', name: 'Go to a chat or folder', letter: 'k', run: openSwitcher },
  { id: 'find', name: 'Find in this chat', letter: 'f', run: openFind },
  { id: 'close', name: 'Close chat', letter: 'w', run: () => closeChat(get().current) },
  { id: 'reopen', name: 'Bring back the last closed chat', letter: 't', run: () => void reopen() },
  { id: 'sidebar', name: 'Show or hide the sidebar', letter: 'b', run: toggleSidebar },
  { id: 'splitRight', name: 'Split the pane, new chat at the right', letter: 'e', run: () => void splitPane('right') },
  { id: 'splitDown', name: 'Split the pane, new chat below', letter: 'o', run: () => void splitPane('down') },
  { id: 'closePane', name: 'Close the pane, its chat stays open', letter: 'p', run: () => closePane() },
  { id: 'files', name: 'Show the files of this folder', letter: 'l', run: toggleFiles },
  { id: 'web', name: 'Open a web page, or go to its address', letter: 'g', run: goToWeb },
  { id: 'pick', name: 'Pick an element of the web page for an agent', letter: 'i', run: pickElement },
  // Also the way out of a web page, and of a file, whose editor has the arrows for itself.
  { id: 'nextPane', name: 'Go to the next pane', letter: 'j', run: nextPane },
  { id: 'view', name: 'Change between terminal and conversation', letter: 'y', run: changeViewHere },
] as const satisfies { id: ActionId; name: string; letter: string; run(): void }[]
export type Action = (typeof ACTIONS)[number]

/** Keys that stay as they are, for the list in Settings. */
export const FIXED: [string, string][] = [
  ['Next or previous tab', 'Ctrl+Tab, Ctrl+Shift+Tab'],
  ['The same, as in browsers', 'Ctrl+Page Down, Ctrl+Page Up'],
  ['A tab by its place', mac ? '⌘1–9' : 'Ctrl+1–9'],
  ['Go to another pane', mac ? '⌥⌘ and an arrow' : 'Ctrl+Shift and an arrow'],
  ['Move the edge of a pane', mac ? '⌃⌘ and an arrow' : 'Alt+Shift and an arrow'],
  ['Bigger, smaller, usual text', mac ? '⌘+, ⌘−, ⌘0' : 'Ctrl++, Ctrl+−, Ctrl+0'],
  ['Copy, paste', mac ? '⌘C, ⌘V' : 'Ctrl+Shift+C, Ctrl+Shift+V'],
  ['Settings', mac ? '⌘,' : 'Ctrl+,'],
]

const ARROWS: Partial<Record<string, Side>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

type Letters = Partial<Record<ActionId, string>>
export const letterOf = (id: ActionId, keys: Letters): string => keys[id] ?? ACTIONS.find((a) => a.id === id)!.letter
export const keyLabel = (id: ActionId, keys: Letters): string => (mac ? '⌘' : 'Ctrl+Shift+') + letterOf(id, keys).toUpperCase()
export const useKey = (id: ActionId): string => useView((v) => keyLabel(id, v.keys))

/** Gives an action another letter. An action that had it takes the old one. */
export function setKey(id: ActionId, letter: string): void {
  if (letter === 'c' || letter === 'v') return
  const { keys } = get()
  const old = letterOf(id, keys)
  const holder = ACTIONS.find((a) => a.id !== id && letterOf(a.id, keys) === letter)
  set({ keys: { ...keys, [id]: letter, ...(holder ? { [holder.id]: old } : {}) } })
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

/** Tells the main process which keys it has to take from a web page that has the keyboard. */
export function watchKeys(): void {
  let told = ''
  const tell = () => {
    const { keys, core, current } = get()
    const letters = ACTIONS.map((a) => letterOf(a.id, keys)).join('')
    const tabs = core ? mates(core, current).length : 0
    if (told === `${letters}${tabs}`) return
    told = `${letters}${tabs}`
    window.app.pageKeys(letters, tabs)
  }
  tell()
  subscribe(tell)
}

function shortcut(event: KeyboardEvent): (() => void) | null {
  const { dialog, menu, details, core, current, connection, keys, fontSize } = get()
  if (event.key === 'Escape') {
    if (dialog || menu || details) return closeOverlays
    if ((event.target as HTMLElement).closest?.('.find:not(.infile)')) return closeFind
    return Object.values(get().pages).some((p) => p.picking) ? stopPicking : null
  }
  if (connection.state !== 'connected' || !core?.mainFolder) return null
  if (event.ctrlKey && event.key === 'Tab') return dialog ? null : () => step(event.shiftKey ? -1 : 1)
  // Without another tab to go to, these reach the program in the terminal, as vim has tabs of its own.
  if ((event.key === 'PageDown' || event.key === 'PageUp') && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
    return dialog || mates(core, current).length < 2 ? null : () => step(event.key === 'PageUp' ? -1 : 1)
  }
  // Only while there are panes to go to. In a text field the arrows stay what they are there.
  const side = ARROWS[event.key]
  if (side && !dialog && isSplit() && inTerminal(event.target)) {
    const held = `${event.ctrlKey ? 'c' : ''}${event.altKey ? 'a' : ''}${event.shiftKey ? 's' : ''}${event.metaKey ? 'm' : ''}`
    if (held === (mac ? 'am' : 'cs')) return () => goToward(side)
    if (held === (mac ? 'cm' : 'as')) return () => nudgePane(side)
  }
  const alone = !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  // Ctrl+Shift+− is undo in shells, and is left to them.
  if (alone && (event.key === '+' || event.key === '=')) return () => setFontSize(fontSize + 1)
  if (alone && !event.shiftKey && event.key === '-') return () => setFontSize(fontSize - 1)
  if (alone && !event.shiftKey && event.code === 'Digit0') return () => setFontSize(FONT_SIZE)
  if (alone && !event.shiftKey && event.key === ',') {
    return dialog?.type === 'settings' ? closeOverlays : dialog ? null : () => set({ dialog: { type: 'settings' }, menu: null, details: false })
  }
  // A tab by its number. Without such a tab the key goes to the shell, where Ctrl+6 and others mean something.
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1]
  if (digit && alone && !event.shiftKey) {
    const tab = mates(core, current)[Number(digit) - 1]
    return tab && !dialog ? () => select(tab.id) : null
  }
  if (!alone || event.shiftKey === mac) return null
  // Letters follow the keyboard's layout; layouts without Latin letters fall back to the key's place.
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace('Key', '').toLowerCase()
  // A letter the user chose goes before the usual one of an action that came with an update.
  const action = ACTIONS.find((a) => keys[a.id] === letter) ?? ACTIONS.find((a) => letterOf(a.id, keys) === letter)
  if (dialog) return action?.id === 'switcher' && dialog.type === 'switcher' ? closeOverlays : null
  if (action) return action.run
  // On macOS the system's own copy and paste already do this.
  if (mac || !inTerminal(event.target)) return null
  if (letter === 'c') return copySelection
  if (letter === 'v') return pasteClipboard
  return null
}

/** Text fields, the file list and an open file keep the arrows, copy and paste for themselves. The message field stands for a terminal. */
const inTerminal = (target: EventTarget | null): boolean =>
  !(target instanceof Element && target.closest('input, textarea:not(.xterm-helper-textarea, .say), .filebody, #files'))
