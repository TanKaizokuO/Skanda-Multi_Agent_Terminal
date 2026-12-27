# Skanda

**A simple terminal for running and managing many coding agents.**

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

Ready-made packages for 64-bit Intel or AMD Linux are under
[Releases](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/releases). On macOS and Windows your agent
builds the app on your computer.

## What it is

Skanda is a desktop app built around real terminals. Start any agent by typing its command; every
folder remembers the chats done in it, and chats keep running when the window closes.

## Status

Early version. The packages are tested on Debian 12, Ubuntu 24.04, Fedora and Arch. On macOS and Windows
the part that runs the shells is tested, but the window has never been opened there, and Git Bash on
Windows does not work yet. Noticing what an agent is doing, resuming old agent chats and separate copies
of a folder are not built yet.

## Run from source

```sh
(cd core && cargo build --release)
cd window && pnpm install && pnpm build && pnpm start
```

## Linux packages

`packaging/linux.sh` needs only Docker and writes a `.deb`, `.rpm`, Arch package and AppImage to `dist/`.
`packaging/try.sh` installs one in a clean container and runs a command in the app.
Run `node packaging/notices.mjs` first when a library was added or updated.

## Layout

- `core/`: the Rust program that runs the shells and keeps the history
- `window/`: the Electron window
- `docs/`: behaviour, protocol and look
- `mock/`: the first design, as clickable pages

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md). You may use, change and share Skanda for any noncommercial
purpose. Commercial use is not allowed. The bundled fonts and libraries
keep their own licenses, listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
