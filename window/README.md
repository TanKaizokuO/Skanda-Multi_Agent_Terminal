# window

The Electron window of the app. It shows the shells that `core` runs, and holds no app rules,
except those for web pages, which live here.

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
  `browser.ts` owns the web pages and the agent's tools for them: each is a `WebContentsView` laid over its pane, without
  a preload and with its own storage. `reading.ts` turns one into text, `keys.ts` says which keys it does not get.
  `element.ts` describes an element the user picked, and `picked.ts` keeps its picture for a day.
- `src/preload`: the only bridge the sandboxed page has.
- `src/renderer`: React for everything around the terminals; `terminals.ts` owns xterm, outside React.
  Output of each chat waits for itself (`main/flow.ts`), so one that floods does not hold up the others.
  `theme.ts` holds the palettes, `themes.ts` reads theme files, `fonts.ts` finds the computer's fonts.
  `layout.ts` holds how the panes share the room, as plain values that the page remembers.
  `talks.ts` holds the conversations with Claude Code that `components/Talk` shows in the place of a terminal. They are
  outside the store, so text that streams in draws one pane. The page draws only the messages in sight.
  `documents.ts` holds the open files and their CodeMirror editors, outside React. It is loaded, like the list of
  files, only when first used, so keep it out of static imports.
  `kinds.ts` tells what a file is by its first bytes, and `Picture`, `Pdf`, `Html` and `Diagram` in `components` show
  those that are not text, each loaded when first used. pdf.js and Mermaid work in workers, whose policy is in
  `main/html.ts`. An HTML file goes through the main process to a frame at `app://shown`, under a policy of its own
  that runs and loads nothing. Keep `frame-src` and `img-src` as narrow as they are.
  `images.ts` shows the pictures programs print and holds their limits. Their decoders are WebAssembly, so the page's
  policy (`electron.vite.config.ts`) has `'wasm-unsafe-eval'` in `script-src`, which allows no `eval`.

## Missing

- Web pages: `window.print()` opens the system's dialog, and frames of other sites are not read for agents.
- A Windows package; the Windows look is written but never run.
- Outside history: shown when the core reports it, not before.
- Seeing the real desktop through the glass.
