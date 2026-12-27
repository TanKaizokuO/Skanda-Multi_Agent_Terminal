import type { ITheme } from '@xterm/xterm'

/** The terminal's colours: the pane of docs/LOOK.md and a 16 colour palette to match. */
export const DARK: ITheme = {
  background: '#0e1319',
  foreground: '#dbe1e6',
  cursor: '#f3ad6c',
  cursorAccent: '#0e1319',
  selectionBackground: '#34465a',
  scrollbarSliderBackground: '#ffffff1f',
  scrollbarSliderHoverBackground: '#ffffff33',
  scrollbarSliderActiveBackground: '#ffffff47',
  black: '#646e7b',
  red: '#f0a18c',
  green: '#96d0a9',
  yellow: '#e8ca93',
  blue: '#92b6e6',
  magenta: '#ceacdd',
  cyan: '#93cbc8',
  white: '#ccd3da',
  brightBlack: '#85919d',
  brightRed: '#ffbaa8',
  brightGreen: '#b2e3c1',
  brightYellow: '#f7ddae',
  brightBlue: '#b4d0f6',
  brightMagenta: '#e3c6ee',
  brightCyan: '#b0e1de',
  brightWhite: '#f5f7f9',
}

export const LIGHT: ITheme = {
  background: '#fdfcfa',
  foreground: '#212a2e',
  cursor: '#a54b0e',
  cursorAccent: '#fdfcfa',
  selectionBackground: '#f3d9c4',
  scrollbarSliderBackground: '#1b2d3224',
  scrollbarSliderHoverBackground: '#1b2d323a',
  scrollbarSliderActiveBackground: '#1b2d3250',
  black: '#212a2e',
  red: '#a23a26',
  green: '#27683f',
  yellow: '#7d540b',
  blue: '#2b5891',
  magenta: '#7a4488',
  cyan: '#186265',
  white: '#697375',
  brightBlack: '#5b6664',
  brightRed: '#bd4a2e',
  brightGreen: '#2e7d4b',
  brightYellow: '#93640c',
  brightBlue: '#386db0',
  brightMagenta: '#93539f',
  brightCyan: '#1d787c',
  brightWhite: '#848e90',
}

export const FONT_SIZE = 14
export const LINE_HEIGHT = 1.35
export const FONT = '"JetBrains Mono Variable", "Symbols Nerd Font Mono", "JetBrainsMono Nerd Font Mono", monospace'
