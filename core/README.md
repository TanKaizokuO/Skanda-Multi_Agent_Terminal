# core

Owns the shells and keeps them alive while no window is open. The window talks
to it over a local socket (a named pipe on Windows), see `../docs/PROTOCOL.md`.

## Run

    cargo build --release
    target/release/core [--socket <path>] [--data-dir <path>]
    target/release/core --print-socket

| | Socket | Data | Shell of a new chat |
| --- | --- | --- | --- |
| Linux | `$XDG_RUNTIME_DIR/skanda/core.sock` | `~/.local/share/skanda` | `$SHELL` |
| macOS | `$TMPDIR/skanda-<uid>/core.sock` | `~/Library/Application Support/skanda` | user record, as a login shell |
| Windows | `\\.\pipe\skanda-<random>` | `%LOCALAPPDATA%\skanda` | PowerShell 7, else 5.1, else cmd |

`CORE_SHELL=<program>` picks another shell (Git Bash, say). A socket folder you
pass must be yours and 0700. zsh, bash and PowerShell report their folder and
commands; cmd its folder only. No profile file is changed.

## Test

    cargo test
    cargo clippy --all-targets -- -D warnings
    cargo test --release --test measure -- --ignored --nocapture   # Linux only
    cargo test --test zsh_real -- --ignored --nocapture

`CORE_TEST_SHELL=<bash>` runs the integration tests in another bash. The last
command runs your real zsh, which writes to your shell history (and to atuin).
To keep both untouched, build with `--no-run` and start the test binary under
`bwrap --dev-bind / / --unshare-net --bind <empty file> ~/.zsh_history`.

## What has been run where

- Linux: all tests run and pass, also in bash 3.2.57 built from source.
- macOS (Apple): all tests pass on GitHub's machine. Intel is only compiled.
- Windows (msvc): all tests pass on GitHub's machine except Git Bash, which
  does not report its folder yet.
- `../.github/workflows/ci.yml` runs all three.

## Missing

Separate copies (`copy.*`), outside sessions. Only Claude Code reports what it does and can take up an old
conversation; other agents are followed by their output (`src/agent.rs`).
Other shells (sh and the like) record no commands, and Windows cannot follow their folder.
