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

/** A terminal's colours under a name. `dark` says which of the two lists it is in. */
export type Palette = { name: string; dark: boolean; colors: ITheme }

/** Built in, each from its authors' own files; their licences are in packaging/palettes. */
export const PALETTES: Palette[] = [
  // github.com/dracula/ghostty: dracula (MIT)
  { name: 'Dracula', dark: true, colors: {
      background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', cursorAccent: '#282a36', selectionBackground: '#44475a',
      black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
      brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
  } },
  // github.com/nordtheme/alacritty: src/nord.yaml (MIT)
  { name: 'Nord', dark: true, colors: {
      background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', cursorAccent: '#2e3440', selectionBackground: '#4c566a',
      black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b', blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
      brightBlack: '#4c566a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4',
  } },
  // github.com/catppuccin/ghostty: themes/catppuccin-mocha.conf (MIT)
  { name: 'Catppuccin Mocha', dark: true, colors: {
      background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', cursorAccent: '#11111b', selectionBackground: '#353749',
      black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#f5c2e7', cyan: '#94e2d5', white: '#a6adc8',
      brightBlack: '#585b70', brightRed: '#f37799', brightGreen: '#89d88b', brightYellow: '#ebd391', brightBlue: '#74a8fc', brightMagenta: '#f2aede', brightCyan: '#6bd7ca', brightWhite: '#bac2de',
  } },
  // github.com/morhetz/gruvbox: colors/gruvbox.vim, its terminal colours, medium contrast (MIT/X11)
  { name: 'Gruvbox Dark', dark: true, colors: {
      background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', cursorAccent: '#282828', selectionBackground: '#504945',
      black: '#282828', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
      brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2',
  } },
  // github.com/folke/tokyonight.nvim: extras/ghostty/tokyonight_night (Apache 2.0)
  { name: 'Tokyo Night', dark: true, colors: {
      background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', cursorAccent: '#1a1b26', selectionBackground: '#283457',
      black: '#15161e', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68', blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', white: '#a9b1d6',
      brightBlack: '#414868', brightRed: '#ff899d', brightGreen: '#9fe044', brightYellow: '#faba4a', brightBlue: '#8db0ff', brightMagenta: '#c7a9ff', brightCyan: '#a4daff', brightWhite: '#c0caf5',
  } },
  // github.com/catppuccin/ghostty: themes/catppuccin-latte.conf (MIT)
  { name: 'Catppuccin Latte', dark: false, colors: {
      background: '#eff1f5', foreground: '#4c4f69', cursor: '#dc8a78', cursorAccent: '#eff1f5', selectionBackground: '#d8dae1',
      black: '#5c5f77', red: '#d20f39', green: '#40a02b', yellow: '#df8e1d', blue: '#1e66f5', magenta: '#ea76cb', cyan: '#179299', white: '#acb0be',
      brightBlack: '#6c6f85', brightRed: '#de293e', brightGreen: '#49af3d', brightYellow: '#eea02d', brightBlue: '#456eff', brightMagenta: '#fe85d8', brightCyan: '#2d9fa8', brightWhite: '#bcc0cc',
  } },
  // github.com/morhetz/gruvbox: colors/gruvbox.vim, as above
  { name: 'Gruvbox Light', dark: false, colors: {
      background: '#fbf1c7', foreground: '#3c3836', cursor: '#3c3836', cursorAccent: '#fbf1c7', selectionBackground: '#d5c4a1',
      black: '#fbf1c7', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#7c6f64',
      brightBlack: '#928374', brightRed: '#9d0006', brightGreen: '#79740e', brightYellow: '#b57614', brightBlue: '#076678', brightMagenta: '#8f3f71', brightCyan: '#427b58', brightWhite: '#3c3836',
  } },
  // github.com/rose-pine/ghostty: dist/rose-pine-dawn (MIT)
  { name: 'Rosé Pine Dawn', dark: false, colors: {
      background: '#faf4ed', foreground: '#464261', cursor: '#464261', cursorAccent: '#faf4ed', selectionBackground: '#dfdad9',
      black: '#f2e9e1', red: '#b4637a', green: '#286983', yellow: '#ea9d34', blue: '#56949f', magenta: '#907aa9', cyan: '#d7827e', white: '#464261',
      brightBlack: '#9893a5', brightRed: '#b4637a', brightGreen: '#286983', brightYellow: '#ea9d34', brightBlue: '#56949f', brightMagenta: '#907aa9', brightCyan: '#d7827e', brightWhite: '#464261',
  } },
  // github.com/altercation/solarized: xresources/solarized, the light half (MIT). Its own selection colour, base2,
  // hardly shows against the background, so the selection is base1 mixed into it.
  { name: 'Solarized Light', dark: false, colors: {
      background: '#fdf6e3', foreground: '#657b83', cursor: '#586e75', cursorAccent: '#fdf6e3', selectionBackground: '#d9d9cc',
      black: '#eee8d5', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#073642',
      brightBlack: '#fdf6e3', brightRed: '#cb4b16', brightGreen: '#93a1a1', brightYellow: '#839496', brightBlue: '#657b83', brightMagenta: '#6c71c4', brightCyan: '#586e75', brightWhite: '#002b36',
  } },
  // github.com/sonph/onehalf: kitty/onehalf-light.conf (MIT)
  { name: 'One Half Light', dark: false, colors: {
      background: '#fafafa', foreground: '#383a42', cursor: '#383a42', cursorAccent: '#fafafa', selectionBackground: '#bfceff',
      black: '#383a42', red: '#e45649', green: '#40a14f', yellow: '#c18401', blue: '#0184bc', magenta: '#a626a4', cyan: '#0997b3', white: '#fafafa',
      brightBlack: '#383a42', brightRed: '#e45649', brightGreen: '#40a14f', brightYellow: '#c18401', brightBlue: '#0184bc', brightMagenta: '#a626a4', brightCyan: '#0997b3', brightWhite: '#fafafa',
  } },
]
