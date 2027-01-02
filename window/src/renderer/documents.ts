/**
 * The open files: their text, undo and cursor, kept outside React as the terminals
 * are, so that a hidden pane loses nothing. Loaded with CodeMirror when a file is
 * first opened.
 *
 * Edits leave only by a save or by the user's word: a file that changed on disk
 * is never read over them, and the core refuses to save over it.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Transaction, type Text } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type Command } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import type { Reply } from '../shared/bridge'
import type { Method, Requests } from '../shared/protocol'
import { sentence } from './actions'
import { kindOf, media, type Kind } from './kinds'
import { get, set, type OpenFile } from './store'

type Doc = {
  view: EditorView
  /** The text as it is on disk, as far as this window knows. */
  saved: Text
  /** The version that a save may go over; null when there is to be no file. */
  version: string | null
  /** The latest version seen on disk, which is not read again. */
  seen: string
  /** Counts saves, so that what was asked before one is not believed after it. */
  saves: number
  saving: Promise<boolean> | null
  /** The last look at the disk failed, and the pane says why. */
  unread: boolean
  scroll: ReturnType<EditorView['scrollSnapshot']> | null
}

const docs = new Map<string, Doc>()
const loading = new Set<string>()

/** Between two looks at the disk; a change has to show within two seconds. */
const LOOK = 900
/** The core refuses more than fits in a frame; main checks it, and this says why. */
const MOST_BYTES = 7 << 20
/** Enough of a file to tell what it is. */
const HEAD = 4096
/** The most the core gives at once; terminals wait behind it. */
const PIECE = 1 << 20
const MOST = { image: 32, pdf: 100 }

/** Where the user is in a picture or PDF, for when it changes on disk or its pane comes back. */
export const places = new Map<string, unknown>()
/** How a viewer on screen opens its own search. */
export const finders = new Map<string, () => void>()

function patch(path: string, change: Partial<OpenFile>): void {
  const file = get().files[path]
  if (!file) return
  if (Object.entries(change).every(([name, value]) => file[name as keyof OpenFile] === value)) return
  set({ files: { ...get().files, [path]: { ...file, ...change } } })
  if ('dirty' in change) tell()
}

let told = false
/** The main process asks before it closes a window that holds edits. */
function tell(): void {
  const unsaved = Object.values(get().files).some((f) => f.dirty)
  if (unsaved !== told) window.app.setUnsaved((told = unsaved))
}

function request<M extends Method>(method: M, params: Requests[M][0]): Promise<Reply<Requests[M][1]>> {
  return window.app.request(method, params)
}

export const explain = (reply: { code: string; message: string }): string =>
  reply.code === 'unknown_method' ? 'The core that runs is older than this window. Restart it to open files.' : sentence(reply.message)

/** Windows line endings are kept; a file that mixes them keeps each byte as it is. */
const lineBreak = (text: string): string => (text.includes('\r\n') && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n')

function state(path: string, text: string): EditorState {
  const language = new Compartment()
  const separator = lineBreak(text)
  const made = EditorState.create({
    doc: text,
    extensions: [
      EditorState.lineSeparator.of(separator),
      EditorView.clipboardInputFilter.of((pasted) => pasted.replace(/\r\n?|\n/g, separator)),
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      syntaxHighlighting(classHighlighter),
      language.of([]),
      keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ 'aria-label': `Text of ${path}` }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) changed(path)
      }),
    ],
  })
  const name = path.split(/[\\/]/).pop()!
  void LanguageDescription.matchFilename(languages, name)
    ?.load()
    .then((support) => {
      const view = docs.get(path)?.view
      view?.dispatch({ effects: language.reconfigure(support) })
    })
  return made
}

function changed(path: string): void {
  const doc = docs.get(path)
  const file = get().files[path]
  if (!doc || !file) return
  const dirty = !doc.view.state.doc.eq(doc.saved)
  // With the edits taken back, the newer file is read again and shown.
  if (!dirty && file.disk === 'changed') doc.seen = doc.version ?? ''
  patch(path, { dirty, edit: file.edit + 1 })
}

/** Opens a file, or looks again at one that is open, now under `root`. */
export function open(root: string, path: string): void {
  const file = get().files[path]
  if (file) {
    patch(path, { root })
    return void refresh(path)
  }
  set({ files: { ...get().files, [path]: { root, status: 'loading', dirty: false, disk: null, problem: null, kind: 'text', bytes: null, formatted: false, edit: 0 } } })
  void load(path)
}

async function load(path: string): Promise<void> {
  const file = get().files[path]
  if (!file || loading.has(path)) return
  loading.add(path)
  await fill(path, file.root).finally(() => loading.delete(path))
}

/** Finds out what a file is, and reads it as that. */
async function fill(path: string, root: string): Promise<void> {
  const had = get().files[path]!.bytes
  const gone = () => !get().files[path] || docs.has(path)
  const refuse = (problem: string) => patch(path, { status: 'refused', bytes: null, problem })
  const head = await request('files.read', { root, path, offset: 0, length: HEAD, ...(had && { known: had.version }) })
  if (gone()) return
  if (!head.ok) {
    if (!had) return refuse(explain(head))
    // What was read stays on screen.
    if (head.code === 'not_found') patch(path, { disk: 'deleted' })
    else if (head.code !== 'disconnected') patch(path, { problem: explain(head) })
    return
  }
  const { version, size = 0, data } = head.result
  if (version === had?.version) return patch(path, { disk: null, problem: null })
  const name = path.split(/[\\/]/).pop()!
  // An older core has no pieces, and gives the text at once.
  let { kind, mime } = kindOf(Uint8Array.fromBase64(data ?? ''), name)
  if (kind === 'image' || kind === 'pdf') {
    const most = MOST[kind]
    if (size > most << 20) return refuse(`${kind === 'pdf' ? 'PDFs' : 'Pictures'} above ${most} MiB are not opened.`)
    const blob = await whole(path, root, version, size, mime)
    if (gone() || !blob) return
    if (!(blob instanceof Blob)) return refuse(explain(blob))
    return patch(path, { status: 'ready', kind, bytes: { blob, version }, disk: null, problem: null })
  }
  const broken = `This ${/\.pdf$/i.test(name) ? 'PDF' : 'picture'} cannot be shown. It may be broken.`
  if (data === '' && media(name)) return refuse(broken)
  // Code and Markdown that only begin like a page or an SVG stay what they are.
  if ((kind === 'html' || kind === 'svg') && !/\.(x?html?|svg)$/i.test(name) && LanguageDescription.matchFilename(languages, name)) kind = 'text'
  return edit(path, root, kind, media(name) ? broken : null)
}

/** All the bytes of a file, piece by piece. Null when it changed meanwhile: the next look at the disk starts again. */
async function whole(path: string, root: string, version: string, size: number, type = ''): Promise<Blob | Extract<Reply<unknown>, { ok: false }> | null> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (let offset = 0; offset < size; offset += PIECE) {
    const reply = await request('files.read', { root, path, offset, length: PIECE })
    if (!get().files[path]) return null
    if (!reply.ok) return reply
    const part = Uint8Array.fromBase64(reply.result.data ?? '')
    if (reply.result.version !== version || part.length !== Math.min(PIECE, size - offset)) return null
    parts.push(part)
  }
  return new Blob(parts, { type })
}

/** Reads a file as text into an editor. `broken` is said of one that should be something else. */
async function edit(path: string, root: string, kind: Kind, broken: string | null): Promise<void> {
  const reply = await request('files.read', { root, path })
  if (!get().files[path] || docs.has(path)) return
  if (!reply.ok) return patch(path, { status: 'refused', bytes: null, problem: reply.code === 'binary' && broken ? broken : explain(reply) })
  const { text = '', version } = reply.result
  const view = new EditorView({ state: state(path, text) })
  docs.set(path, { view, saved: view.state.doc, version, seen: version, saves: 0, saving: null, unread: false, scroll: null })
  patch(path, { status: 'ready', problem: null, disk: null, kind, bytes: null, formatted: kind !== 'text' })
}

/** Shows the disk's text, as a change that keeps the cursor where it can. */
function replace(path: string, doc: Doc, text: string, undoable: boolean): void {
  if (lineBreak(text) !== doc.view.state.lineBreak) {
    doc.view.setState(state(path, text))
    doc.saved = doc.view.state.doc
    return changed(path)
  }
  const next = doc.view.state.toText(text)
  doc.saved = next
  if (next.eq(doc.view.state.doc)) return changed(path)
  // Positions count a line break as one, whatever it is.
  const [a, b] = [doc.view.state.doc.toString(), next.toString()]
  let from = 0
  while (from < a.length && a[from] === b[from]) from++
  let end = 0
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  doc.view.dispatch({
    changes: { from, to: a.length - end, insert: next.slice(from, b.length - end) },
    annotations: Transaction.addToHistory.of(undoable),
  })
}

/** Looks whether the file changed on disk: takes it when there are no edits, else warns. */
export async function refresh(path: string): Promise<void> {
  const file = get().files[path]
  if (!file) return
  const doc = docs.get(path)
  // Refused before: it may be text by now, or in an open folder.
  if (!doc) return load(path)
  if (doc.saving) return
  const saves = doc.saves
  const reply = await request('files.read', { root: file.root, path, known: file.disk === 'deleted' ? '' : doc.seen })
  if (doc.saves !== saves || docs.get(path) !== doc) return
  if (!reply.ok) {
    if (reply.code === 'disconnected') return
    if (reply.code === 'not_found') return patch(path, { disk: 'deleted' })
    // Another kind of file took its place: it is shown as that.
    if (reply.code === 'binary' && !get().files[path]!.dirty) {
      doc.view.destroy()
      docs.delete(path)
      patch(path, { status: 'loading', problem: null, disk: null })
      return load(path)
    }
    doc.unread = true
    return patch(path, { problem: explain(reply) })
  }
  // A message of a save that failed stays.
  if (doc.unread) patch(path, { problem: null })
  doc.unread = false
  const { text, version } = reply.result
  if (text === undefined) return
  doc.seen = version
  const same = doc.view.state.toText(text).eq(doc.view.state.doc)
  if (get().files[path]!.dirty && !same) return patch(path, { disk: 'changed' })
  doc.version = version
  replace(path, doc, text, false)
  patch(path, { disk: null })
}

/** Saves; false when the edits are still only here, with the reason in the pane. */
export async function save(path: string): Promise<boolean> {
  const doc = docs.get(path)
  const file = get().files[path]
  if (!doc || !file) return true
  if (doc.saving) {
    await doc.saving
    return save(path)
  }
  // Nothing to write, and no reason to touch the file.
  if (!file.dirty && !file.disk) return true
  doc.saving = write(path, doc, file.root).finally(() => (doc.saving = null))
  return doc.saving
}

async function write(path: string, doc: Doc, root: string): Promise<boolean> {
  const snapshot = doc.view.state.doc
  const text = doc.view.state.sliceDoc()
  if (new TextEncoder().encode(JSON.stringify(text)).length > MOST_BYTES) {
    patch(path, { problem: 'Not saved: the text is too long to be saved from here.' })
    return false
  }
  doc.saves++
  const reply = await request('files.write', { root, path, text, version: doc.version })
  doc.saves++
  if (docs.get(path) !== doc) return reply.ok
  if (!reply.ok) {
    if (reply.code === 'changed') {
      // The next look says whether it changed or is gone.
      doc.seen = ''
      patch(path, { disk: 'changed', problem: null })
    } else {
      patch(path, { problem: `Not saved: ${reply.code === 'disconnected' ? 'The core is not connected.' : explain(reply)}` })
    }
    return false
  }
  doc.saved = snapshot
  doc.version = doc.seen = reply.result.version
  patch(path, { disk: null, problem: null, dirty: !doc.view.state.doc.eq(snapshot) })
  return !get().files[path]?.dirty
}

/** Drops the edits for what is on disk. Undo brings them back. */
export async function reload(path: string): Promise<void> {
  const doc = docs.get(path)
  const file = get().files[path]
  if (!doc || !file) return
  const reply = await request('files.read', { root: file.root, path })
  if (docs.get(path) !== doc) return
  if (!reply.ok) return patch(path, { problem: explain(reply) })
  doc.version = doc.seen = reply.result.version
  replace(path, doc, reply.result.text ?? '', true)
  patch(path, { disk: null, problem: null })
}

/** The user has seen that the disk differs, and saves over it. */
export function overwrite(path: string): Promise<boolean> {
  const doc = docs.get(path)
  if (doc) doc.version = get().files[path]?.disk === 'deleted' ? null : doc.seen
  return save(path)
}

/** Lets go of a file, edits and all: only for one that is saved, or that the user gave up. */
export function forget(path: string): void {
  docs.get(path)?.view.destroy()
  docs.delete(path)
  places.delete(path)
  const { [path]: gone, ...files } = get().files
  if (!gone) return
  set({ files })
  tell()
}

/** Puts the editor of a file into `host`; the returned function takes it out again. */
export function attach(path: string, host: HTMLElement): () => void {
  const doc = docs.get(path)
  if (!doc) return () => {}
  host.append(doc.view.dom)
  if (doc.scroll) doc.view.dispatch({ effects: doc.scroll })
  doc.view.requestMeasure()
  return () => {
    if (docs.get(path) !== doc) return
    doc.scroll = doc.view.scrollSnapshot()
    doc.view.dom.remove()
  }
}

export const focus = (path: string): void => docs.get(path)?.view.focus()
export const measure = (path: string): void => docs.get(path)?.view.requestMeasure()
export const text = (path: string): string => docs.get(path)?.view.state.sliceDoc() ?? ''
export const find = (path: string): void => {
  finders.get(path)?.()
  const view = docs.get(path)?.view
  if (view) (openSearchPanel as Command)(view)
}

const watched = new Set<string>()
let timer = 0

function look(): void {
  if (!document.hidden) for (const path of watched) void refresh(path)
}

/** Looks at the disk for a file while its pane is on screen. */
export function watch(path: string): () => void {
  watched.add(path)
  timer ||= window.setInterval(look, LOOK)
  void refresh(path)
  return () => {
    watched.delete(path)
    if (!watched.size) {
      clearInterval(timer)
      timer = 0
    }
  }
}
