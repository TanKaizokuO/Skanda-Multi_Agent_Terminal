/** Checks what the page asks for before it reaches the core. Unknown fields are dropped. */
import { isAbsolute, relative, sep } from 'node:path'
import type { PageAction } from '../shared/bridge'
import type { Method } from '../shared/protocol'

type Check = (value: unknown) => boolean

const id: Check = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff
const side: Check = (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000
const path: Check = (v) => typeof v === 'string' && v.length <= 4096 && !v.includes('\0') && isAbsolute(v)
const title: Check = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 400 && !/[\0-\x1f\x7f]/.test(v)
const text: Check = (v) => typeof v === 'string' && v.length <= 1000
/** The text of a saved entry, or of a log for an agent: other control characters could end a paste early, or act as keys. */
const entry: Check = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 65536 && !/[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(v)
const flag: Check = (v) => typeof v === 'boolean'
const version: Check = (v) => typeof v === 'string' && v.length <= 100
/** The text of a file: a longer one would not fit in a frame to the core. */
const content: Check = (v) => typeof v === 'string' && Buffer.byteLength(JSON.stringify(v)) <= 7 << 20
/** The core has the limits. */
const place: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0
/** A message to an agent goes as data, so it can hold anything. */
const message: Check = (v) => typeof v === 'string' && v.trim().length > 0 && Buffer.byteLength(v) <= 256 << 10
const answers: Check = (v) =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length <= 20 && JSON.stringify(v).length <= 64 << 10 &&
  Object.values(v).every((a) => typeof a === 'string' || (Array.isArray(a) && a.every((one) => typeof one === 'string')))
const ids: Check = (v) => Array.isArray(v) && v.length <= 1000 && v.every(id)
const paths: Check = (v) => Array.isArray(v) && v.length <= 1000 && v.every(path)
const limit: Check = (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v)

const agent: Check = (v) => v === 'claude' || v === 'codex'

const size = { cols: side, rows: side }
const chat = { chat: id }
const file = { root: path, path }

const SHAPES: Record<Method, Record<string, Check>> = {
  'state.get': {},
  'settings.setMainFolder': { path },
  'settings.setAwake': { mode: (v) => v === 'never' || v === 'working' || v === 'always' },
  'chat.create': { folder: optional(path), ...size },
  'folder.open': { path, ...size },
  'chat.attach': { ...chat, ...size },
  'chat.detach': chat,
  'chat.seen': chat,
  'chat.resize': { ...chat, ...size },
  'chat.rename': { ...chat, title },
  'chat.reorder': { chats: ids },
  'chat.close': { ...chat, force: optional((v) => typeof v === 'boolean'), workers: optional((v) => v === 'stop') },
  'orchestrator.start': { folder: path, ...size },
  'workers.stop': chat,
  'folder.pin': { path },
  'folder.unpin': { path },
  'folder.reorder': { pinned: paths },
  'folder.join': { path, into: path },
  'folder.split': { path },
  'history.list': { folder: path, query: optional(text), limit: optional(limit) },
  'history.open': { key: text, ...size },
  'copy.keep': { ...chat, mark: optional((v) => typeof v === 'boolean') },
  'copy.discard': chat,
  'tools.permit': { ...chat, group: text, answer: (v) => v === 'ask' || v === 'allow' || v === 'never' },
  'tools.switch': { group: text, on: (v) => typeof v === 'boolean' },
  'control.stop': {},
  'control.actions': chat,
  'quick.list': { folder: optional(path) },
  'quick.save': { id: optional(id), name: title, text: entry, folder: optional(path), run: flag },
  'quick.remove': { id },
  'quick.reorder': { ids },
  'quick.run': { id, chat: optional(id), folder: optional(path), cols: optional(side), rows: optional(side) },
  'pull.get': { ...chat, stopped: optional(flag) },
  'pull.failures': chat,
  'pull.send': { ...chat, text: entry },
  'files.list': { ...file, known: optional(version) },
  'files.read': { ...file, known: optional(version), offset: optional(place), length: optional(place) },
  'files.where': file,
  'files.write': { ...file, text: content, version: (v) => v === null || version(v) },
  'account.add': { agent, name: title },
  'account.rename': { id: text, name: title },
  'account.remove': { id: text },
  'account.choose': { agent, account: text },
  'account.switch': { on: flag },
  'account.open': { id: text, ...size },
  'chat.setAccount': { ...chat, agent, account: text, resume: optional(flag) },
  'chat.setView': { ...chat, view: (v) => v === 'terminal' || v === 'talk' },
  'talk.attach': chat,
  'talk.detach': chat,
  'talk.older': { ...chat, before: place },
  'talk.send': { ...chat, text: message },
  'talk.answer': { ...chat, request: text, allow: flag, words: optional((v) => typeof v === 'string' && v.length <= 65536), answers: optional(answers) },
  'talk.interrupt': chat,
}

/** The core checks it again, with every link followed. */
function within(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

export function checkRequest(method: unknown, params: unknown): Record<string, unknown> | null {
  if (typeof method !== 'string' || !Object.hasOwn(SHAPES, method)) return null
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return null
  const clean: Record<string, unknown> = {}
  for (const [name, check] of Object.entries(SHAPES[method as Method])) {
    const value = (params as Record<string, unknown>)[name]
    if (!check(value)) return null
    if (value !== undefined) clean[name] = value
  }
  if (method.startsWith('files.') && !within(clean.root as string, clean.path as string)) return null
  return clean
}

export const isPageId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,40}$/.test(value)

const pixels: Check = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 20000
const PAGE_ACTIONS = new Set(['back', 'forward', 'reload', 'halt', 'tools', 'stop', 'allow', 'close', 'full'])

export function checkPageAction(value: unknown): PageAction | null {
  if (typeof value !== 'object' || value === null) return null
  const action = value as Record<string, unknown>
  const good =
    action.do === 'open' ? typeof action.address === 'string' && action.address.length <= 4096
    : action.do === 'zoom' ? action.by === -1 || action.by === 0 || action.by === 1
    : action.do === 'focus' ? Number.isInteger(action.after)
    : action.do === 'hand' ? id(action.chat)
    : action.do === 'pick' ? flag(action.on)
    : action.do === 'place' ? action.box === null || (typeof action.box === 'object' && ['x', 'y', 'width', 'height'].every((side) => pixels((action.box as Record<string, unknown>)[side])))
    : typeof action.do === 'string' && PAGE_ACTIONS.has(action.do)
  return good ? (value as PageAction) : null
}
