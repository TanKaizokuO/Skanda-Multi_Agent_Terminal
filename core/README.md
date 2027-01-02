# core

Owns the shells and keeps them alive while no window is open. The window talks
to it over a local socket (a named pipe on Windows), see `../docs/PROTOCOL.md`.

## Run

    cargo build --release
    target/release/core [--socket <path>] [--data-dir <path>]
    target/release/core --print-socket
    target/release/core --stop-control   # ends the control of the desktop

| | Socket | Data | Shell of a new chat |
| --- | --- | --- | --- |
| Linux | `$XDG_RUNTIME_DIR/skanda/core.sock` | `~/.local/share/skanda` | `$SHELL` |
| macOS | `$TMPDIR/skanda-<uid>/core.sock` | `~/Library/Application Support/skanda` | user record, as a login shell |
| Windows | `\\.\pipe\skanda-<random>` | `%LOCALAPPDATA%\skanda` | PowerShell 7, else 5.1, else cmd |

`CORE_SHELL=<program>` picks another shell (Git Bash, say). A socket folder you
pass must be yours and 0700. zsh, bash and PowerShell report their folder and
commands; cmd its folder only. No profile file is changed.

Keeping the computer awake (`src/awake.rs`) runs `systemd-inhibit` or
`caffeinate`; `CORE_AWAKE=<program>` runs another one in its place, which the
tests do.

The pull request of a chat (`src/pull.rs`) is read with the user's own `gh`;
`CORE_GH=<program>` runs another one in its place. The tests use a stand-in, and
never reach GitHub.

An account (`src/hub/accounts.rs`) is the folder `accounts/<id>` in the data
folder, readable only by the user. Claude Code and Codex keep their sign-in in
it. The core makes it, names it to them, and neither opens nor deletes it.

## Tools for agents

`core --tools` is an MCP server over standard input and output, which passes
calls on to the running core. Claude Code gets it by itself in a chat. Any other
agent that knows MCP can be given the command `core` with the argument
`--tools`; `$SKANDA_CORE` in a chat is the full path. It needs the variables
`SKANDA_CHAT` and `SKANDA_SOCKET` of the chat. Some agents pass on only the
variables they are told to. Outside a chat it has no tools.

Any program of the same user can claim to be a chat by setting `SKANDA_CHAT`.
Asking the user is therefore no defence against the user's own programs.

A tool is added in `src/tools.rs`, and carried out in `src/hub/calls.rs` or by
the window (`../window/src/main/tools.ts`). Those of the Orchestrator are in
`src/hub/workers.rs`.

Control of the desktop is in `src/desktop.rs`, with one part for each system:
`src/desktop/sway.rs` speaks Wayland and Sway's messages, `src/desktop/x11.rs`
X11. Both are pure Rust and start no other program. `src/desktop/mac.rs` is for
macOS and stays off until someone has tried it there (`../docs/MAC.md`); it
starts the core once more as `core --mark`, which shows the mark and has the
stop key. Who has control, for how long and what was done is in
`src/hub/control.rs`.

## Test

    cargo test
    cargo clippy --all-targets -- -D warnings
    cargo test --release --test measure -- --ignored --nocapture   # Linux only
    cargo test --test zsh_real -- --ignored --nocapture

`CORE_TEST_SHELL=<bash>` runs the integration tests in another bash. The last
command runs your real zsh, which writes to your shell history (and to atuin).
To keep both untouched, build with `--no-run` and start the test binary under
`bwrap --dev-bind / / --unshare-net --bind <empty file> ~/.zsh_history`.

`tests/desktop.rs` starts its own headless Sway and its own Xvfb, and takes every
trace of your desktop out of the environment of the core it tests. It needs
`sway`, `foot` and `Xvfb`, and for one test `swaylock`. A test whose
programs are missing says so (`--nocapture`) and passes.

## What has been run where

- Linux: all tests run and pass, also in bash 3.2.57 built from source.
- macOS (Apple): all tests pass on GitHub's machine. Intel is only compiled.
- Windows (msvc): all tests pass on GitHub's machine, also in Git Bash.
- `../.github/workflows/ci.yml` runs all three.

## Missing

Outside sessions. Only Claude Code reports what it does and can take up an old
conversation; other agents are followed by their output (`src/agent.rs`).
Other shells (sh and the like) record no commands, and Windows cannot follow their folder.
