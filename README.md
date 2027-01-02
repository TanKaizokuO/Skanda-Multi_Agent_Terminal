<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.webp"><img src="docs/images/home-light.webp" alt="The Skanda window: pinned folders and their chats on the left with the history below, and one terminal on the right showing a code change and passing tests" width="100%"></picture>

# Skanda

**A simple terminal for running and managing many coding agents.**

Linux and macOS · over 300 automated tests · no account · no tracking

[Install](#install) · [Features](#features) · [Look around](#look-around) · [Keys](#keys) · [Status](#status) · [Run from source](#run-from-source) · [License](#license)

![Rust](https://img.shields.io/badge/Rust-core-b7410e?logo=rust&logoColor=white&style=flat-square)
![Electron 45](https://img.shields.io/badge/Electron-45-2b2e3a?logo=electron&logoColor=9feaf9&style=flat-square)
![React 19](https://img.shields.io/badge/React-19-20232a?logo=react&logoColor=61dafb&style=flat-square)
![TypeScript 7](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white&style=flat-square)
![License: PolyForm Noncommercial](https://img.shields.io/badge/License-PolyForm_Noncommercial-5b7083?style=flat-square)

</div>

Skanda is a desktop app built around real terminals. Start any agent by typing its command. Every folder remembers
the chats done in it, and chats keep running when the window closes. There is one sidebar and one terminal, or up
to four side by side, and nothing else to manage.

## Install

### Let your agent do it

Paste this into Claude Code or any other coding agent on your computer. It also covers Windows, which has no package
yet, so there your agent builds the app.

```text
Install the Skanda desktop app on this computer from
https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal

1. Find out my operating system, its version and the processor type. Read the README first.
2. On Linux and macOS, read install.sh from the repository, tell me in one line what it will
   do, and run it.
3. On Windows, or if there is no package for my system, clone the repository and follow
   "Run from source" in the README and in window/README.md. It needs Rust, Node 22 and pnpm 10.
4. Before you install any other tool, or need my password, tell me what it is for and ask me.
   Do not change my shell's settings, and do not turn off any security feature.
5. Check that it works: start the app, and make sure its window opens and stays open.
6. Tell me in plain words what you installed, how to open the app and how to remove it.
   If something failed, show me the error and do not call it done.
```

### Or run one command

On Linux or macOS, paste this into a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/main/install.sh | sh
```

[`install.sh`](install.sh) finds the package for your system, checks its checksum and installs it. On Linux it uses your
package manager, which asks for your password. Where there is none for it, the app goes into your home folder. Run it
again to update.

### Or download it yourself

All files are under [Releases](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases).

| Your system | Intel and AMD | ARM | Install |
|---|---|---|---|
| macOS 13 or newer | [`.dmg`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-x64.dmg) | [`.dmg`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-arm64.dmg) (Apple M chips) | Open it and drag Skanda to Applications, then see below |
| Debian, Ubuntu, Mint | [`.deb`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-amd64.deb) | [`.deb`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-arm64.deb) | `sudo apt install ./skanda-*.deb` |
| Fedora | [`.rpm`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-x86_64.rpm) | [`.rpm`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-aarch64.rpm) | `sudo dnf install ./skanda-*.rpm` |
| openSUSE | [`.rpm`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-x86_64.rpm) | [`.rpm`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-aarch64.rpm) | `sudo zypper install --allow-unsigned-rpm ./skanda-*.rpm` |
| Arch | [`.pacman`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-x64.pacman) | [`.pacman`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-aarch64.pacman) | `sudo pacman -U skanda-*.pacman` |
| Other Linux | [`.AppImage`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-x86_64.AppImage) | [`.AppImage`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.4.2/skanda-0.4.2-arm64.AppImage) | `chmod +x skanda-*.AppImage`, then open it |

**On a Mac**, a downloaded Skanda is blocked the first time, because it is not signed with a paid Apple account. Open it
once, then go to System Settings → Privacy & Security and choose Open Anyway. `install.sh` does not run into this.

**Not possible:** Linux without glibc, such as Alpine, 32-bit systems, and Linux with a glibc older than 2.30. Electron,
which draws the window, does not run there.

## Features

<div align="center">

<a href="core/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/terminals-dark.svg"><img src="docs/cards/terminals-light.svg" width="264" alt="Real terminals: Type claude, codex or any other agent, as in your own shell. Any command-line agent."></picture></a>
<a href="docs/SPEC.md#behaviour"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/folders-dark.svg"><img src="docs/cards/folders-light.svg" width="264" alt="Folders remember: Each folder keeps a list of the chats done in it and inside it. History with search."></picture></a>
<a href="docs/SPEC.md#behaviour"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/pins-dark.svg"><img src="docs/cards/pins-light.svg" width="264" alt="Pinned folders: Keep the folders you use most on top; click one to hide its chats. Drag to reorder."></picture></a>
<a href="docs/SPEC.md#architecture"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/running-dark.svg"><img src="docs/cards/running-light.svg" width="264" alt="Keeps running: Close the window and your chats carry on; open it to return. Same shells, same output."></picture></a>
<a href="docs/LOOK.md#keys"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/switcher-dark.svg"><img src="docs/cards/switcher-light.svg" width="264" alt="Quick switcher: Find an open chat, a folder or an old chat by typing a few letters. Ctrl + Shift + K."></picture></a>
<a href="docs/SPEC.md#privacy"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/private-dark.svg"><img src="docs/cards/private-light.svg" width="264" alt="Stays with you: No account and no tracking; your chats stay on your computer. Output is never saved."></picture></a>

</div>

## Look around

A new chat is a plain terminal in your main folder. Go to a folder with `cd`, and the chat moves under that folder in
the sidebar. Your other chats stay where they are. Only a folder you pin also gathers the chats of the folders inside it.
To have two folders as one, drag the name of one onto the other; right-click the name, or one of its chats, to take it
out again.
The tabs at the top are the open chats of the folder on screen. The history at the bottom follows that chat.
Drop files or folders from your file manager onto the terminal to type their paths; nothing runs until you press Enter.
Programs that print pictures with Sixel or the iTerm2 protocol, such as `img2sixel` and `imgcat`, show them in the
terminal. The Kitty protocol is not supported.

Give the terminals another look under *Settings*: pick colours for light and for dark, import a Ghostty or Warp theme,
and set any monospace font of your computer.

Prefer to read rather than watch a terminal? Press *Conversation* above a chat with Claude Code to see its messages as
formatted text and answer its requests with buttons. *Terminal* takes you back to the same conversation.

Save the commands and prompts you type often under *Settings*, for every folder or for one. Type their name in the quick
switcher: <kbd>Enter</kbd> puts one into the chat on screen, <kbd>Shift</kbd> <kbd>Enter</kbd> into a new chat. A
right-click on a + button lists them too. One set to run at once is run at a shell prompt or sent to an agent; anywhere
else it is only typed.
Open and edit a file beside the terminal: <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>L</kbd> lists the files of the folder,
<kbd>Enter</kbd> opens one and <kbd>Ctrl</kbd> <kbd>S</kbd> saves it. Markdown can also be shown formatted.
Pictures, PDFs, HTML files and Mermaid diagrams are shown as what they are, without their scripts and without the
network.
See the page you are building beside the terminal: <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>G</kbd>, then an address such as
`localhost:3000`. It is for testing pages, not an everyday browser: no downloads, saved passwords or extensions.
To show an agent what you mean, press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>I</kbd> and click an element of the page. Its
HTML, styles, selector and picture go into the agent's message, without what is in form fields. Add what you want, then send.

<table>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/switcher-dark.webp"><img src="docs/images/switcher-light.webp" alt="The quick switcher over the terminal, with one open chat and one old chat found for the letters web"></picture>
<br><b>Quick switcher</b><br>
Press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> and type a few letters to find an open chat, a folder or an old chat.
With nothing typed, <kbd>Enter</kbd> goes back to the chat before.
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/empty-dark.webp"><img src="docs/images/empty-light.webp" alt="The empty window: a round mountain picture, the words No open chats and a New chat button"></picture>
<br><b>A quiet start</b><br>
Press <kbd>Enter</kbd> for the first chat.
</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/home-dark.webp" alt="Skanda in its dark look"><br><b>Dark</b></td>
<td width="50%" valign="top"><img src="docs/images/home-light.webp" alt="Skanda in its light look"><br><b>Light</b></td>
</tr>
</table>

Skanda follows your system's dark or light setting. The button at the top right of the window changes it.

## Working with agents

- **See who needs you.** Each chat shows whether its agent is working, has finished or waits for your answer. A
  notification comes when Skanda is not in front. Claude Code reports this by itself; other agents are followed by what
  they print, which is less exact.
- **See what keeps the computer busy.** A chat whose programs use much of the processor for longer than half a minute
  shows how much, also when its agent has finished and left something running. Linux only for now.
- **Go on where you left off.** An old Claude Code chat in the history takes up its conversation when you click it. After a
  restart of the computer, or after closing Skanda with *Stop them*, all chats open again and the Claude Code conversations
  that were open resume. Other agents have to be started by hand.
- **Two agents, one repository.** A second agent in the same Git repository gets a separate copy, made from the last
  commit and without files Git ignores (such as `.env` or `node_modules`). Then press *Keep changes* or *Discard*. Kept
  changes arrive as uncommitted edits, and where both sides changed the same lines Skanda asks first.
- **See the pull request.** With GitHub's `gh` installed and signed in, the line above the terminal shows the pull request
  of the chat's folder, its checks and its review. The log of a failed check can go to the agent, after you have read it.
  Besides the web pages you or an agent open, this is all Skanda uses the network for, through your `gh`: at most once a minute and once more
  when an agent stops, and not while the window is hidden.
- **Let an agent test your page.** With your permission Claude Code opens a page in a pane beside its chat, reads it,
  clicks, types, takes pictures and reads the console. It can then open everything your computer reaches, also
  `localhost` and your own network. You see what it does, and **Stop** ends it at once. A page you opened yourself is
  yours until you hand it over. Frames of other sites are not read, and a page can still try to mislead an agent.
- **One task, several agents.** The Orchestrator in the sidebar is an agent that splits a big task and gives the parts to
  up to four workers. You see each worker as a chat under it, answer the ones that ask, and decide what to keep: every
  worker has a separate copy, and nothing reaches your folder without **Keep changes**. Outside Git there is one worker at
  a time, in the folder itself. Only Claude Code for now, and every worker uses your plan.
- **Several accounts.** Add accounts for Claude Code and Codex under *Settings*, choose the one for new chats, or
  right-click a chat to give it another. You sign in inside a chat, through the agent, and Skanda never reads a sign-in.
  Your settings, memory, hooks and MCP servers stay with your normal account. When a limit stops Claude Code, Skanda offers
  to go on with another account and the same conversation, or does it by itself if you switch that on. Codex does not report
  its limits. Check the terms of your provider: some limit the use of several accounts.
- **Agents can work with Skanda.** Claude Code gets Skanda's own tools, beside your other MCP servers. For now they list
  your open chats and read the state of one, never what is on its screen, and use a web page. The first use in a chat asks you, and you can
  take your answer back or switch the tools off in Settings. To give them to another agent that knows MCP, add a server
  with the command that `echo "$SKANDA_CORE"` prints in a chat and the argument `--tools`, and let it pass on the
  variables `SKANDA_CHAT` and `SKANDA_SOCKET`. Your own programs can claim to be any chat, so the question does not
  protect you from them.
- **Agents can use your other apps, if you let them.** Off until you switch it on in *Settings*. An agent can then ask to see
  the screen, click and type in any app. You allow one chat for 15 minutes; a mark on the screen shows it, and *Stop* or
  <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Esc</kbd> ends it at once. Each chat lists what its agent did. Pictures of your screen
  go to the service behind the agent. Works on Linux under Sway and X11; not yet on macOS, and not on Windows, GNOME or KDE
  with Wayland, where Settings says so.

## Keys

| Keys | What they do |
|---|---|
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>N</kbd> | New chat in your main folder |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>D</kbd> | New chat in the folder on screen, as the + beside its name does |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> | Quick switcher: go to any chat or folder; <kbd>Enter</kbd> alone goes back to the chat before |
| <kbd>Ctrl</kbd> <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Del</kbd> / <kbd>Backspace</kbd> | Move or delete by the word, in zsh and bash |
| <kbd>Shift</kbd> <kbd>Enter</kbd> | New line in an agent's message, without sending it |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | Next chat in this folder; add <kbd>Shift</kbd> for the one before |
| <kbd>Ctrl</kbd> <kbd>Page Down</kbd> / <kbd>Page Up</kbd> | Next chat in this folder, or the one before |
| <kbd>Ctrl</kbd> <kbd>1</kbd> to <kbd>9</kbd> | A chat in this folder by the number of its tab |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>B</kbd> | Hide or show the sidebar |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>W</kbd> | Close the chat and move it to the history; asks first if something is running |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>T</kbd> | Bring back the chat closed last |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>E</kbd> / <kbd>O</kbd> | Split the pane: a new chat at the right, or below. Up to four, and a tab can be dragged in |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Go to the pane at that side |
| <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Move the edge of the pane |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>P</kbd> | Close the pane; its chat stays open as a tab |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>F</kbd> | Find text in the chat or file with the keyboard |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>L</kbd> | Show or hide the files of the folder |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>J</kbd> | Go to the next pane; the way out of a file or a web page |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>G</kbd> | Open a web page beside the terminal, or go to its address |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>I</kbd> | Pick an element of the web page for an agent |
| <kbd>Ctrl</kbd> <kbd>S</kbd> | Save the file, in a file pane |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Bigger, smaller or usual text |
| <kbd>Ctrl</kbd> <kbd>,</kbd> | Settings, where the letters of these keys can be changed |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>C</kbd> / <kbd>V</kbd> | Copy and paste in the terminal |

Every other key goes to the terminal. On macOS the letters are the same, with <kbd>⌘</kbd> alone; the arrows go between panes with <kbd>⌘</kbd> <kbd>⌥</kbd>, and move edges with <kbd>⌘</kbd> <kbd>⌃</kbd>.

## Status

This is an early version.

| | |
|---|---|
| **Linux** | Intel and AMD packages tested on Debian 12, Ubuntu 24.04, Fedora, openSUSE, Rocky Linux 9 and Arch; ARM packages on Debian 12, Ubuntu 24.04, Fedora and openSUSE |
| **macOS** | Needs macOS 13 or newer. Tested on an Apple and an Intel Mac |
| **Windows** | The part that runs the shells is tested, but nobody has opened the window there yet |
| **Not built yet** | Old chats held outside Skanda in the history, and resuming agents other than Claude Code |

## Run from source

You need Rust, Node 22 and pnpm 10.

```sh
git clone https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal.git
cd Skanda-Multi_Agent_Terminal
(cd core && cargo build --release)
cd window && pnpm install && pnpm build && pnpm start
```

| Command | What it does |
|---|---|
| `packaging/linux.sh` | Builds the Linux packages for both processors into `dist/`; needs only Docker |
| `packaging/mac.sh` | Builds the macOS package for the Mac it runs on into `dist/` |
| `packaging/try.sh` | Installs a package in a clean container and runs a command in the app |
| `node packaging/notices.mjs` | Updates the library credits after a library was added or updated |
| `node window/test/readme-pictures.mjs` | Takes the pictures on this page from the built app |

<details>
<summary><b>Project layout</b></summary>

```text
core/         the Rust program that runs the shells and keeps the history
window/       the Electron window
install.sh    installs the app on Linux and macOS
packaging/    Linux and macOS packages and their tests
docs/         behaviour, protocol, look, and the pictures on this page
mock/         the first design, as clickable pages
```

</details>

How the app should behave is written in [`docs/SPEC.md`](docs/SPEC.md), and how its two parts talk to each other in
[`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md). You may use, change and share Skanda for any noncommercial purpose.
Commercial use is not allowed. The bundled fonts and libraries keep their own licenses, listed in
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

## Contact

Found a problem? [Open an issue](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/issues) or write to
[tanishqbhattacharjee22@gmail.com](mailto:tanishqbhattacharjee22@gmail.com).
