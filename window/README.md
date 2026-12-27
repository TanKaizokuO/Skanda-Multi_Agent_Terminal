# window

The Electron window of the app. It shows the shells that `core` runs, and holds no app rules.

## Run

```sh
pnpm install                                   # pnpm 10, Node 22
node node_modules/electron/install.js          # only if Electron's own download did not run
(cd ../core && cargo build --release)
pnpm dev                                       # or: pnpm build && pnpm start
```

The core is found in `$CORE_BIN`, else `../core/target/release|debug`, and outlives the window.
`CORE_SOCKET` and `CORE_DATA_DIR` point it somewhere else, for trying things safely.

## Check

```sh
pnpm typecheck && pnpm test && pnpm build
pnpm e2e           # needs sway: runs headless, with its own profile, socket, home and data
pnpm measure       # speed and memory of the built app, as JSON
pnpm screenshots   # app and mock side by side; SHOTS=<folder>
pnpm scene         # repaints the blurred ridge behind the glass
```

`test/fake-core.mjs` speaks `docs/PROTOCOL.md` and can produce every state the real core cannot yet.
`core.log` in the app's profile folder holds only what the core says about itself.

## Layout

- `src/main`: finds, starts and talks to the core; terminal bytes go to the page on a private port.
- `src/preload`: the only bridge the sandboxed page has.
- `src/renderer`: React for everything around the terminals; `terminals.ts` owns xterm, outside React.

## Missing

- Packaging and installers; the macOS and Windows looks are written but never run.
- Agent states, separate copies and outside history: shown when the core reports them, not before.
- Search inside a terminal, font size and key settings, seeing the real desktop through the glass.
