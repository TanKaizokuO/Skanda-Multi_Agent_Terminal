<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.webp"><img src="docs/images/home-light.webp" alt="The Skanda window: pinned folders and their chats on the left with the history below, and one terminal on the right showing a code change and passing tests" width="100%"></picture>

# Skanda

**A simple terminal for running and managing many coding agents.**

4 Linux packages · 130 automated tests · no account · no tracking

[Install](#install-it-with-your-agent) · [Features](#features) · [Look around](#look-around) · [Keys](#keys) · [Status](#status) · [Run from source](#run-from-source) · [License](#license)

![Rust](https://img.shields.io/badge/Rust-core-b7410e?logo=rust&logoColor=white&style=flat-square)
![Electron 45](https://img.shields.io/badge/Electron-45-2b2e3a?logo=electron&logoColor=9feaf9&style=flat-square)
![React 19](https://img.shields.io/badge/React-19-20232a?logo=react&logoColor=61dafb&style=flat-square)
![TypeScript 7](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white&style=flat-square)
![License: PolyForm Noncommercial](https://img.shields.io/badge/License-PolyForm_Noncommercial-5b7083?style=flat-square)

</div>

Skanda is a desktop app built around real terminals. Start any agent by typing its command. Every folder remembers
the chats done in it, and chats keep running when the window closes. There is one sidebar and one terminal, and
nothing else to manage.

## Install it with your agent

Paste this into Claude Code or any other coding agent on your computer:

```text
Install the Skanda desktop app on this computer from
https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal

1. Find out my operating system, its version and the processor type. Read the README first.
2. If the repository has a release with a package for my system, download it from there:
   .deb for Debian, Ubuntu and Mint, .rpm for Fedora, .pacman for Arch, .AppImage for other
   Linux systems. Install it with my system's package manager so that its dependencies come too.
3. If there is no such release, clone the repository and build it:
   - 64-bit Intel or AMD Linux with Docker: run packaging/linux.sh, then install the package
     for my system from dist/.
   - Anything else: follow "Run from source" in the README and in window/README.md. It needs
     Rust, Node 22 and pnpm 10.
4. Before you install any other tool, or need my password, tell me what it is for and ask me.
   Do not change my shell's settings, and do not turn off any security feature.
5. Check that it works: start the app, and make sure its window opens and stays open.
6. Tell me in plain words what you installed, how to open the app and how to remove it.
   If something failed, show me the error and do not call it done.
```

### Or download it yourself

For 64-bit Intel or AMD computers. All files are under [Releases](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases).

| Your system | Download | Install |
|---|---|---|
| Debian, Ubuntu, Mint | [`.deb`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.1.1/skanda-0.1.1-amd64.deb) | `sudo apt install ./skanda-0.1.1-amd64.deb` |
| Fedora | [`.rpm`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.1.1/skanda-0.1.1-x86_64.rpm) | `sudo dnf install ./skanda-0.1.1-x86_64.rpm` |
| Arch | [`.pacman`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.1.1/skanda-0.1.1-x64.pacman) | `sudo pacman -U skanda-0.1.1-x64.pacman` |
| Other Linux | [`.AppImage`](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases/download/v0.1.1/skanda-0.1.1-x86_64.AppImage) | `chmod +x skanda-0.1.1-x86_64.AppImage`, then open it |

On macOS and Windows there is no package yet, so your agent builds the app on your computer.

## Features

<div align="center">

<a href="core/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/terminals-dark.svg"><img src="docs/cards/terminals-light.svg" width="264" alt="Real terminals: Type claude, codex or any other agent, as in your own shell. Any command-line agent."></picture></a>
<a href="docs/SPEC.md#behaviour"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/folders-dark.svg"><img src="docs/cards/folders-light.svg" width="264" alt="Folders remember: Each folder keeps a list of the chats done in it and inside it. History with search."></picture></a>
<a href="docs/SPEC.md#behaviour"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/pins-dark.svg"><img src="docs/cards/pins-light.svg" width="264" alt="Pinned folders: Keep the folders you use most on top; click one for a new chat. Drag to reorder."></picture></a>
<a href="docs/SPEC.md#architecture"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/running-dark.svg"><img src="docs/cards/running-light.svg" width="264" alt="Keeps running: Close the window and your chats carry on; open it to return. Same shells, same output."></picture></a>
<a href="docs/LOOK.md#keys"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/switcher-dark.svg"><img src="docs/cards/switcher-light.svg" width="264" alt="Quick switcher: Find an open chat, a folder or an old chat by typing a few letters. Ctrl + Shift + K."></picture></a>
<a href="docs/SPEC.md#privacy"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/cards/private-dark.svg"><img src="docs/cards/private-light.svg" width="264" alt="Stays with you: No account and no tracking; your chats stay on your computer. Output is never saved."></picture></a>

</div>

## Look around

A new chat is a plain terminal in your main folder. Go to a folder with `cd`, and the chat moves under that folder in
the sidebar. The tabs at the top are the open chats of the folder on screen. The history at the bottom follows that chat.

<table>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/switcher-dark.webp"><img src="docs/images/switcher-light.webp" alt="The quick switcher over the terminal, with one open chat and one old chat found for the letters web"></picture>
<br><b>Quick switcher</b><br>
Press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> and type a few letters to find an open chat, a folder or an old chat.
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
- **Go on where you left off.** An old Claude Code chat in the history takes up its conversation when you click it. After a
  restart of the computer, all chats open again and running Claude Code agents continue. Other agents have to be started by hand.
- **Two agents, one repository.** A second agent in the same Git repository gets a separate copy, made from the last
  commit and without files Git ignores (such as `.env` or `node_modules`). Then press *Keep changes* or *Discard*. Kept
  changes arrive as uncommitted edits, and where both sides changed the same lines Skanda asks first.

## Keys

| Keys | What they do |
|---|---|
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>N</kbd> | New chat |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> | Quick switcher |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | Next chat in this folder; add <kbd>Shift</kbd> for the one before |
| <kbd>Ctrl</kbd> <kbd>1</kbd> to <kbd>9</kbd> | A chat in this folder by the number of its tab |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>B</kbd> | Hide or show the sidebar |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>W</kbd> | Close the chat and move it to the history; asks first if something is running |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>T</kbd> | Bring back the chat closed last |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>F</kbd> | Find text in the chat on screen |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Bigger, smaller or usual text |
| <kbd>Ctrl</kbd> <kbd>,</kbd> | Settings, where the letters of these keys can be changed |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>C</kbd> / <kbd>V</kbd> | Copy and paste in the terminal |

Every other key goes to the terminal. On macOS the letters are the same, with <kbd>⌘</kbd> alone.

## Status

This is an early version.

| | |
|---|---|
| **Linux** | Packages tested on Debian 12, Ubuntu 24.04, Fedora and Arch |
| **macOS and Windows** | The part that runs the shells is tested, but nobody has opened the window there yet. Git Bash on Windows does not work yet |
| **Newer than the packages** | The tabs, the settings and everything under [Working with agents](#working-with-agents) came after version 0.1.1. Until the next version, run Skanda from source to have them |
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
| `packaging/linux.sh` | Builds the four Linux packages into `dist/`; needs only Docker |
| `packaging/try.sh` | Installs a package in a clean container and runs a command in the app |
| `node packaging/notices.mjs` | Updates the library credits after a library was added or updated |
| `node window/test/readme-pictures.mjs` | Takes the pictures on this page from the built app |

<details>
<summary><b>Project layout</b></summary>

```text
core/         the Rust program that runs the shells and keeps the history
window/       the Electron window
packaging/    Linux packages and their tests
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
