# Look: dark glass

Chosen by the owner on 2026-12-27. Reference: `mock/looks/glass.html`, dark theme. Light theme exists and follows the same file.

- **The scene is part of the app.** The mock's dusk wallpaper cannot be assumed on a real desktop, so the window carries its own dusk backdrop behind the title bar and sidebar, already blurred and stored as a static image. This looks the same on every system and costs nothing to draw. Showing the real desktop through the window is an optional setting, off by default.
- **The terminal is a solid pane.** Never blurred, never transparent.
- **Panes** lie in the same solid pane, parted by one thin line, without gaps or corners of their own. Each has its chat's mark and name above it in small grey text. The one with the keyboard has a light bar with a bright line on top and bold text, and the only solid cursor. Never amber, which means "needs you". Its tab is the filled one; the tabs of the other panes have only an outline. With one pane nothing of this is there.
- **A file** lies in a pane like a terminal: solid, with its path in the small text above it, a dot while it has changes that are not saved, and a cross that closes it. Its colours are those of the terminal. A trouble with it is a line above the text with a sand bar, never amber, with the ways out as buttons. Pictures, PDFs, HTML files and diagrams have one quiet line of small buttons below them. A page of a PDF or an HTML file stays white in the dark, as its author drew it; diagrams are drawn in the colours of the theme. What is transparent shows two quiet greys. The list of files is a narrow column at the right, with ignored files dimmed.
- **A web page** lies in a pane too, under its title and one line with back, forward, reload, the address, its size and the developer tools. A page that failed, or an address that does not open here, gives a sentence and not the browser's own error page. While an agent can use the page, a line above it says whose agent, with a blue bar and a dot that fills while it works, and a dark Stop button; after Stop the bar is grey and the button says "Allow again". Never amber or green, which are the marks of chats. While the user picks an element, its button is filled, a line with the same blue bar says what a click does and that Escape ends it, and the browser's own blue frame lies around the element under the pointer. While a menu, a dialog, a message or a drag lies over the page, a still picture of it takes its place, so that nothing seems to move.
- **At most one live blur at a time**, only for a menu, the switcher or a dialog.
- **Status:** amber dot = needs you. Green tick = finished, ready to keep or discard. Slow arc = working. Pin mark = pinned folder. Three small bars with a percentage = keeps the processor busy; grey, because it asks nothing of the user. On a pull request: tick = checks passed, cross = failed, three dots = running, each also in words.
- **Control of the desktop:** a slim solid line under the title bar with a clay edge and a clay dot, above every dialog so that Stop always works. Clay as for what cannot be undone, never amber, which means "needs you". The mark on the screen itself is the same in small, dark in both themes, at the top in the middle; the core draws it from a picture, because the window may be hidden.
- **Motion:** 120 to 220 ms, transform and opacity only, never delays input, and clicks always land while something moves. Respects reduced motion.
- **Terminal content is drawn by the shell and the agent.** The app sets the font, spacing, padding and the 16-colour palette; it does not restyle what an agent prints. The highlighted question in the mock is therefore not reproduced inside the terminal: a question shows through the amber dot and the amber line under the top line. Only a question of the app itself, whether an agent may use its tools, has a box over the terminal.
- Fonts: Inter and JetBrains Mono, bundled with their licences.
- **Terminal colours.** Light and dark each have their own choice; without one, the colours are the app's own (`theme.ts`). The built-in palettes are their authors' colours (only Solarized Light has a stronger selection), with their licences in `packaging/palettes`. A palette colours the terminal pane, the pane headers and the file panes; everything around them stays. Terminals keep a contrast of 3 at least, and file panes brighten or darken a colour until they reach it too. Search marks of a palette are its yellow laid on its background. No theme is fetched from the network.
- **Terminal font.** The bundled JetBrains Mono, or an installed monospace font, listed or typed by name. A font that is not there falls back to the bundled one, and Settings says so. It applies to terminals only; file panes and the rest of the window keep the bundled fonts.

## Conversation
A chat with Claude Code can be shown as a conversation in the place of its terminal, on the terminal's own background and in its text size. The button at the right of the top line names the other view.
- Messages of the user stand in a quiet box. The words of Claude Code stand bare, formatted like a Markdown file.
- Thinking, tools and answered requests are one folded line each: name, what about, and a word for how it ended. Only "failed" has a colour. Notes are one faint line.
- A request stands above the message field with an amber edge, as it needs the user. It is the only amber here.
- It stays at the end while the user is there. Above that, nothing moves under their eyes.
- Short messages of the app appear at the top right here, so that they never cover a button.

## Keys
Ctrl with an arrow or Delete goes by the word in zsh and bash: the app binds these where neither the system nor the user has. Ctrl+Backspace is sent as Ctrl+W, which deletes the word before. Shift+Enter is sent as Ctrl+J: a new line in agents, and the same as Enter in shells.

The mock used browser-safe keys. The real app must not take keys that shells use (Ctrl+K, Alt+B, Alt+N). Ctrl with a number is taken only while there is a tab with that number, and Ctrl with Page Up or Page Down only while there is more than one tab. The arrows that go between panes and move their edges are taken only while there is more than one pane; zsh and bash give them no meaning. In a file they stay with the editor, which selects by the word with them, and in a web page with the page; Ctrl+Shift+J leaves both.

| Action | Linux, Windows | macOS |
|---|---|---|
| New chat | Ctrl+Shift+N | Cmd+N |
| New chat in the folder on screen | Ctrl+Shift+D | Cmd+D |
| Switcher | Ctrl+Shift+K | Cmd+K |
| Next / previous tab (chats of this folder) | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+Page Down / Ctrl+Page Up | same |
| Tab 1 to 9 | Ctrl+1 to Ctrl+9 | Cmd+1 to Cmd+9 |
| Hide sidebar | Ctrl+Shift+B | Cmd+B |
| Close chat | Ctrl+Shift+W | Cmd+W |
| Bring back the last closed chat | Ctrl+Shift+T | Cmd+T |
| Split: new chat at the right / below | Ctrl+Shift+E / Ctrl+Shift+O | Cmd+E / Cmd+O |
| Go to the pane at that side | Ctrl+Shift+arrow | Cmd+Option+arrow |
| Move the edge of the pane | Alt+Shift+arrow | Cmd+Ctrl+arrow |
| Close the pane, not the chat | Ctrl+Shift+P | Cmd+P |
| Find in this chat, or in the file with the keyboard | Ctrl+Shift+F | Cmd+F |
| Show or hide the list of files | Ctrl+Shift+L | Cmd+L |
| Open a web page, or go to its address | Ctrl+Shift+G | Cmd+G |
| Pick an element of the web page for an agent, or stop picking | Ctrl+Shift+I | Cmd+I |
| Go to the next pane, also out of a file or a web page | Ctrl+Shift+J | Cmd+J |
| In a picture, a PDF or a diagram: bigger / smaller / fit / actual size (1:1) | + / - / 0 / 1, Ctrl+wheel | same |
| Find in a PDF | Ctrl+F | Cmd+F |
| Save the file (in a file pane; Ctrl+F finds there too) | Ctrl+S | Cmd+S |
| Bigger / smaller / usual text, or web page while it has the keyboard | Ctrl++ / Ctrl+- / Ctrl+0 | Cmd++ / Cmd+- / Cmd+0 |
| Stop the control of the desktop (in front of any app, and only while an agent has it) | Ctrl+Alt+Esc | not yet |
| Settings | Ctrl+, | Cmd+, |
| Copy / paste | Ctrl+Shift+C / V | Cmd+C / V |
| Change between terminal and conversation (Claude Code) | Ctrl+Shift+Y | Cmd+Y |
| In a conversation: send / new line / stop / scroll | Enter / Shift+Enter / Esc / Page Up, Page Down | same |

The letters can be changed in Settings; the keys held with them cannot, so that no shell key is ever taken. Copy and paste stay as they are. Ctrl+Shift+- is undo in shells and is left to them.
