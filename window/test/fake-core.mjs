#!/usr/bin/env node
/**
 * A stand-in core for UI tests: speaks docs/PROTOCOL.md and can produce every
 * status, copies, history and errors. Its "shell" only echoes, plus a few words:
 *   cd <dir> | exit | die | flood <MB> | paste-on | mouse-on | size
 * A test drives the rest over the same socket with `test.*` requests.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const socketPath = option('--socket') ?? join(tmpdir(), `fake-core-${process.getuid?.() ?? 0}`, 'core.sock')
if (args.includes('--print-socket')) {
  console.log(socketPath)
  process.exit(0)
}
const dataDir = option('--data-dir') ?? join(dirname(socketPath), 'data')
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
chmodSync(dirname(socketPath), 0o700)

const store = join(dataDir, 'fake.json')
const saved = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : {}
const state = { mainFolder: saved.mainFolder ?? null, pinned: saved.pinned ?? [], joined: saved.joined ?? [], awake: saved.awake ?? 'never', history: saved.history ?? [], quick: saved.quick ?? [], accounts: saved.accounts ?? { list: [], chosen: { claude: '', codex: '' }, switch: false } }
const tools = { groups: [{ id: 'chats', name: 'See your chats', about: 'The names, folders and states of all open chats.', on: true }, { id: 'orchestrator', name: 'Lead workers', about: 'Start other agents as workers, read their answers, send them messages and stop them. Only the Orchestrator can, and starting it allows this.', on: true }, { id: 'computer', name: 'See and use your desktop', about: 'Take pictures of the screen, click and type in any app. The agent can then do whatever you can do on this computer.', on: false, problem: null, minutes: 15 }], asks: [], answers: [], control: null, stopLine: "bindsym Ctrl+Alt+End exec '/opt/skanda/core' --stop-control" }
const actions = new Map()
let controlTime = 15 * 60e3
let controlEnd
/** As the core does: after a stop the chat is refused, and after the time it may ask again. */
const endControl = (stopped) => {
  clearTimeout(controlEnd)
  const { chat } = tools.control
  tools.control = null
  tools.answers = [...tools.answers.filter((a) => a.group !== 'computer' || a.chat !== chat), ...(stopped ? [{ chat, group: 'computer', allow: false }] : [])]
  emit('tools.updated', { tools })
}
const save = () => writeFileSync(store, JSON.stringify(state))

const chats = new Map()
const clients = new Set()
const calls = []
let lastId = 0

const frame = (kind, body) => {
  const out = Buffer.alloc(5 + body.length)
  out.writeUInt32LE(1 + body.length, 0)
  out[4] = kind
  body.copy(out, 5)
  return out
}
const json = (value) => frame(0, Buffer.from(JSON.stringify(value)))
const output = (chat, bytes) => {
  const id = Buffer.alloc(4)
  id.writeUInt32LE(chat)
  return frame(1, Buffer.concat([id, bytes]))
}
const emit = (event, data) => {
  for (const c of clients) if (c.greeted) c.socket.write(json({ event, data }))
}

const within = (p, root) => p === root || p.startsWith(root === '/' ? '/' : root + '/')
const listing = (cwd) => state.joined.flatMap((j) => [j.path, j.into]).find((p) => p === cwd) ?? state.pinned.filter((p) => within(cwd, p)).sort((a, b) => b.length - a.length)[0] ?? cwd
const view = (c) => ({
  id: c.id, order: c.order, key: c.key, title: c.title, titleSet: c.titleSet, folder: c.agent ? c.home : listing(c.cwd), cwd: c.cwd,
  agent: c.agent, status: c.status, untouched: c.untouched, copy: c.copy, load: c.load, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt,
  orchestrator: !!c.orchestrator, parent: c.parent ?? null,
  accounts: c.accounts ?? {}, account: c.account ?? null, limited: !!c.limited,
})
let awakeProblem = null
const awake = () => ({ mode: state.awake, problem: awakeProblem })
const fullState = () => ({ mainFolder: state.mainFolder, pinned: state.pinned, joined: state.joined, chats: [...chats.values()].map(view), home: homedir(), awake: awake(), tools, accounts: state.accounts })
const changed = (c) => emit('chat.updated', { chat: view(c) })

const accountsChanged = (answer = {}) => {
  save()
  emit('accounts.updated', { accounts: state.accounts })
  return answer
}

class Refused extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
const need = (id) => {
  const c = chats.get(id)
  if (!c) throw new Refused('not_found', 'no such chat')
  return c
}
const folderThere = (p) => {
  try {
    if (statSync(p).isDirectory()) return p
  } catch {}
  throw new Refused('not_found', 'no such folder')
}

function print(c, text) {
  const bytes = Buffer.from(text)
  c.buffer = Buffer.concat([c.buffer, bytes]).subarray(-(1 << 20))
  for (const client of c.viewers) client.socket.write(output(c.id, bytes))
}
const prompt = (c) => print(c, `\x1b[36m${c.cwd.replace(homedir(), '~')}\x1b[0m $ `)

function open(cwd, extra = {}) {
  const c = {
    id: ++lastId, order: lastId, key: randomUUID(), title: 'Shell', titleSet: false, cwd: folderThere(cwd), home: cwd, agent: null,
    status: 'shell', untouched: true, copy: null, load: null, createdAt: Date.now(), lastUsedAt: Date.now(),
    buffer: Buffer.alloc(0), line: '', viewers: new Set(), size: [80, 24], ...extra,
  }
  chats.set(c.id, c)
  prompt(c)
  return c
}

function close(c) {
  chats.delete(c.id)
  emit('chat.removed', { chat: c.id })
  if (c.untouched) return
  state.history.unshift({ key: c.key, title: c.title, folder: c.agent ? c.home : c.cwd, agent: c.agent, closedAt: Date.now(), outside: false })
  save()
  emit('history.changed', {})
}

const workers = (lead) => [...chats.values()].filter((c) => c.parent === lead.key && c.agent)

/** One with changes stays, so that they can be kept. */
function stop(c) {
  if (!c.copy?.filesChanged) return close(c)
  Object.assign(c, { agent: null, status: 'exited', copy: { ...c.copy, ready: true } })
  changed(c)
}

function flood(c, megabytes) {
  const line = 'x'.repeat(99) + '\n'
  const block = Buffer.from(line.replace('\n', '\r\n').repeat(640))
  let left = Math.ceil((megabytes * 1e6) / block.length)
  const go = () => {
    while (left > 0 && chats.has(c.id)) {
      left--
      let room = true
      for (const client of c.viewers) room = client.socket.write(output(c.id, block)) && room
      if (!room) return void [...c.viewers][0].socket.once('drain', go)
    }
    if (chats.has(c.id)) {
      print(c, 'flood-done\r\n')
      prompt(c)
    }
  }
  go()
}

function run(c, command) {
  const [name, ...rest] = command.trim().split(/\s+/)
  if (!name) return prompt(c)
  c.untouched = false
  if (!c.titleSet && !['cd', 'clear', 'exit'].includes(name)) c.title = command.trim().slice(0, 30)
  if (name === 'exit') return close(c)
  if (name === 'die') {
    c.status = 'exited'
    changed(c)
    return
  }
  if (name === 'cd') {
    const to = resolve(c.cwd, (rest.join(' ') || homedir()).replace(/^~/, homedir()))
    try {
      c.cwd = folderThere(to)
    } catch {
      print(c, `cd: no such folder\r\n`)
    }
  } else if (name === 'flood') {
    changed(c)
    return flood(c, Number(rest[0] ?? 10))
  } else if (name === 'paste-on') print(c, '\x1b[?2004h')
  else if (name === 'mouse-on') print(c, '\x1b[?1000h\x1b[?1006h')
  else if (name === 'size') print(c, `${c.size[0]}x${c.size[1]}\r\n`)
  else print(c, `${name}: ran\r\n`)
  changed(c)
  prompt(c)
}

function input(c, data) {
  calls.push({ method: 'input', chat: c.id, data: data.toString('latin1') })
  if (c.status === 'exited') return
  c.lastUsedAt = Date.now()
  let text = data.toString()
  // Terminal replies and arrow keys are not typing.
  text = text.replace(/\x1b\[20[01]~/g, '').replace(/\x1b(\[[0-9;?<>]*[ -/]*[@-~]|O.|\][^\x07\x1b]*(\x07|\x1b\\))/g, '')
  for (const ch of text) {
    if (ch === '\r' || ch === '\n') {
      print(c, '\r\n')
      const line = c.line
      c.line = ''
      run(c, line)
      if (!chats.has(c.id)) return
    } else if (ch === '\x7f') {
      if (c.line) print(c, '\b \b')
      c.line = c.line.slice(0, -1)
    } else if (ch >= ' ') {
      c.line += ch
      print(c, ch)
    } else if (ch === '\x03') {
      c.line = ''
      print(c, '^C\r\n')
      prompt(c)
    }
  }
}

const methods = {
  hello: (p, client) => {
    if (p.protocol !== 1) throw new Refused('unsupported_protocol', 'this core speaks protocol 1')
    client.greeted = true
    return { protocol: 1, version: 'fake' }
  },
  'state.get': () => fullState(),
  'settings.setMainFolder': (p) => {
    state.mainFolder = folderThere(p.path)
    save()
    return fullState()
  },
  'settings.setAwake': (p) => {
    state.awake = p.mode
    awakeProblem = null
    save()
    emit('awake.updated', { awake: awake() })
    return { awake: awake() }
  },
  'chat.create': (p) => {
    const c = open(p.folder ?? state.mainFolder ?? homedir(), { size: [p.cols, p.rows] })
    changed(c)
    return view(c)
  },
  'folder.open': (p) => {
    const same = [...chats.values()].find((c) => c.untouched && c.cwd === p.path && c.status !== 'exited')
    if (same) return view(same)
    return methods['chat.create']({ ...p, folder: p.path })
  },
  'chat.detach': (p, client) => {
    need(p.chat).viewers.delete(client)
    return {}
  },
  'chat.seen': (p) => {
    const c = need(p.chat)
    if (c.status === 'finished') c.status = 'idle'
    changed(c)
    return {}
  },
  'chat.resize': (p) => {
    need(p.chat).size = [p.cols, p.rows]
    return {}
  },
  'chat.rename': (p) => {
    const c = need(p.chat)
    Object.assign(c, { title: p.title.trim(), titleSet: true })
    changed(c)
    return view(c)
  },
  'chat.reorder': (p) => {
    const moving = p.chats.map(need)
    const places = moving.map((c) => c.order).sort((a, b) => a - b)
    moving.forEach((c, i) => {
      c.order = places[i]
      changed(c)
    })
    return {}
  },
  'chat.close': (p) => {
    const c = need(p.chat)
    if ((c.running || workers(c).length) && !p.force) throw new Refused('busy', 'something is still running')
    if (p.workers === 'stop') workers(c).forEach(stop)
    close(c)
    return {}
  },
  'orchestrator.start': (p) => {
    const c = open(p.folder, { title: 'Orchestrator', titleSet: true, agent: 'claude', status: 'idle', orchestrator: true, size: [p.cols, p.rows] })
    changed(c)
    return view(c)
  },
  'workers.stop': (p) => {
    workers(need(p.chat)).forEach(stop)
    return {}
  },
  'folder.pin': (p) => pins([...state.pinned.filter((x) => x !== p.path), folderThere(p.path)]),
  'folder.unpin': (p) => pins(state.pinned.filter((x) => x !== p.path)),
  'folder.reorder': (p) => pins(p.pinned),
  'folder.join': (p) => {
    const into = state.joined.find((j) => j.path === p.into)?.into ?? p.into
    if (into === p.path) throw new Refused('invalid_params', 'a folder cannot be put into itself')
    const others = state.joined.filter((j) => j.path !== p.path).map((j) => (j.into === p.path ? { ...j, into } : j))
    return joined([...others, { path: p.path, into }])
  },
  'folder.split': (p) => joined(state.joined.filter((j) => j.path !== p.path)),
  'history.list': (p) => {
    const host = state.joined.find((j) => j.path === p.folder)?.into ?? p.folder
    const scopes = [host, ...state.joined.filter((j) => j.into === host).map((j) => j.path)]
    const q = (p.query ?? '').toLowerCase()
    return state.history
      .filter((h) => scopes.some((s) => within(h.folder, s)))
      .map((h) => ({ ...h, command: `${h.title} ${h.folder}`.toLowerCase().includes(q) ? null : h.commands?.find((c) => c.toLowerCase().includes(q)) }))
      .filter((h) => h.command !== undefined)
      .slice(0, p.limit ?? 200)
  },
  'history.open': (p) => {
    const item = state.history.find((h) => h.key === p.key)
    if (!item) throw new Refused('not_found', 'no such history entry')
    const c = open(item.folder, { key: item.key, title: item.title, titleSet: true, agent: item.agent, untouched: false, status: item.agent ? 'idle' : 'shell', size: [p.cols, p.rows] })
    state.history = state.history.filter((h) => h !== item)
    save()
    changed(c)
    emit('history.changed', {})
    return view(c)
  },
  'copy.keep': (p) => {
    const { clash } = need(p.chat)
    if (clash && !p.mark) throw new Refused('conflict', clash.join('\n'))
    return finishCopy(p.chat)
  },
  'copy.discard': (p) => finishCopy(p.chat),
  'tools.offer': () => ({}),
  'tool.answer': () => ({}),
  'tools.permit': ({ chat, group, answer }) => {
    const others = (all) => all.filter((a) => a.chat !== chat || a.group !== group)
    tools.asks = others(tools.asks)
    tools.answers = [...others(tools.answers), ...(answer === 'ask' ? [] : [{ chat, group, allow: answer === 'allow' }])]
    if (group === 'computer') {
      tools.control = answer === 'allow' ? { chat, until: Date.now() + controlTime, stopKey: 'Ctrl+Alt+Escape' } : null
      clearTimeout(controlEnd)
      if (tools.control) controlEnd = setTimeout(() => endControl(false), controlTime)
    }
    emit('tools.updated', { tools })
    return {}
  },
  'control.stop': () => {
    if (tools.control) endControl(true)
    return {}
  },
  'control.actions': ({ chat }) => ({ actions: actions.get(chat) ?? [] }),
  'tools.switch': ({ group, on }) => {
    tools.groups.find((g) => g.id === group).on = on
    emit('tools.updated', { tools })
    return {}
  },

  'account.add': ({ agent, name }) => {
    const id = randomUUID()
    const account = { id, agent, name: name.trim(), folder: join(dataDir, 'accounts', id) }
    state.accounts.list.push(account)
    return accountsChanged(account)
  },
  'account.rename': ({ id, name }) => {
    state.accounts.list.find((a) => a.id === id).name = name.trim()
    return accountsChanged()
  },
  'account.remove': ({ id }) => {
    const { list, chosen } = state.accounts
    state.accounts.list = list.filter((a) => a.id !== id)
    for (const agent in chosen) if (chosen[agent] === id) chosen[agent] = ''
    return accountsChanged()
  },
  'account.choose': ({ agent, account }) => {
    state.accounts.chosen[agent] = account
    return accountsChanged()
  },
  'account.switch': ({ on }) => {
    state.accounts.switch = on
    return accountsChanged()
  },
  'account.open': ({ id, cols, rows }) => {
    const { agent, name } = state.accounts.list.find((a) => a.id === id)
    const c = open(state.mainFolder, { size: [cols, rows] })
    Object.assign(c, { title: name, titleSet: true, agent, home: c.cwd, status: 'idle', accounts: { [agent]: id }, account: id })
    changed(c)
    return view(c)
  },
  'chat.setAccount': ({ chat, agent, account, resume }) => {
    const c = need(chat)
    c.accounts = { ...c.accounts, [agent]: account }
    if (resume) Object.assign(c, { account, limited: false })
    changed(c)
    return { chat: view(c), ended: true }
  },

  'quick.list': (p) =>
    state.quick.filter((q) => {
      if (!p.folder || !q.folder) return true
      const host = state.joined.find((j) => j.path === q.folder)?.into ?? q.folder
      return [host, q.folder, ...state.joined.filter((j) => j.into === host).map((j) => j.path)].some((s) => within(p.folder, s))
    }),
  'quick.save': (p) => {
    const entry = { id: p.id ?? 1 + Math.max(0, ...state.quick.map((q) => q.id)), name: p.name.trim(), text: p.text.replace(/\r\n?/g, '\n').trimEnd(), folder: p.folder ?? null, run: p.run }
    keep(p.id ? state.quick.map((q) => (q.id === p.id ? entry : q)) : [...state.quick, entry])
    return entry
  },
  'quick.remove': (p) => keep(state.quick.filter((q) => q.id !== p.id)),
  'quick.reorder': (p) => keep(p.ids.map((id) => state.quick.find((q) => q.id === id))),
  'quick.run': (p) => {
    const q = state.quick.find((q) => q.id === p.id)
    const c = p.chat ? need(p.chat) : open(p.folder, { size: [p.cols, p.rows] })
    const shown = c.buffer.toString()
    const unmarked = q.text.includes('\n') && shown.lastIndexOf('\x1b[?2004h') <= shown.lastIndexOf('\x1b[?2004l')
    if (unmarked && p.chat) throw new Refused('unmarked', 'this program runs each line as it arrives')
    changed(c)
    if (unmarked) setTimeout(() => emit('quick.held', { chat: c.id, text: q.text }), 300)
    else {
      print(c, q.text.replaceAll('\n', '\r\n'))
      if (q.run && c.status !== 'needs_you') {
        print(c, '\r\n')
        run(c, q.text)
      } else c.line += q.text
    }
    return view(c)
  },

  // A test gives a chat its `pull` and `failures` with `test.patch`.
  'pull.get': (p) => ({ pull: need(p.chat).pull ?? null }),
  'pull.failures': (p) => {
    const { failures } = need(p.chat)
    if (!failures) throw new Refused('not_found', 'there is no pull request here')
    return failures
  },
  'pull.send': (p) => {
    const c = need(p.chat)
    if (!c.agent) throw new Refused('no_agent', 'no agent runs in this chat')
    print(c, p.text.replaceAll('\n', '\r\n'))
    return {}
  },

  // Only tests use these.
  'test.patch': (p) => {
    const c = need(p.chat)
    Object.assign(c, p.patch)
    if (p.patch.agent && !p.patch.home) c.home = c.cwd
    changed(c)
    return view(c)
  },
  'test.print': (p) => {
    print(need(p.chat), p.text)
    return {}
  },
  'test.history': (p) => {
    state.history.push(...p.items.map((h, i) => ({ key: randomUUID(), agent: 'claude', closedAt: Date.now() - (i + 1) * 3600e3, outside: false, title: basename(h.folder), ...h })))
    save()
    emit('history.changed', {})
    return {}
  },
  'test.ask': (p) => {
    tools.asks.push({ chat: p.chat, group: p.group ?? 'chats' })
    emit('tools.updated', { tools })
    return {}
  },
  'test.control': (p) => {
    if (p.time) controlTime = p.time
    if (p.problem !== undefined) Object.assign(tools.groups.find((g) => g.id === 'computer'), { problem: p.problem, on: false })
    if (p.action) {
      actions.set(p.chat, [...(actions.get(p.chat) ?? []), { at: Date.now(), done: true, window: null, x: null, y: null, characters: null, keys: null, ...p.action }])
      emit('control.acted', { chat: p.chat })
    }
    emit('tools.updated', { tools })
    return {}
  },
  'test.emit': (p) => {
    emit(p.event, p.data)
    return {}
  },
  'test.awake': (p) => {
    awakeProblem = p.problem
    emit('awake.updated', { awake: awake() })
    return {}
  },
  'test.calls': () => calls,
  'test.chats': () => [...chats.values()].map((c) => ({ ...view(c), size: c.size, viewers: c.viewers.size })),
}

function pins(next) {
  state.pinned = next
  save()
  emit('pinned.updated', { pinned: next })
  for (const c of chats.values()) changed(c)
  return { pinned: next }
}

function joined(next) {
  state.joined = next
  save()
  emit('joined.updated', { joined: next })
  for (const c of chats.values()) changed(c)
  return { joined: next }
}

function keep(next) {
  state.quick = next
  save()
  emit('quick.updated', { quick: next })
  return {}
}

function finishCopy(id) {
  const c = need(id)
  if (!c.copy?.ready) throw new Refused('not_ready', 'there is nothing to keep yet')
  c.copy = null
  c.status = c.agent ? 'idle' : 'shell'
  changed(c)
  return view(c)
}

function request(client, { id, method, params = {} }) {
  if (!method.startsWith('test.') && method !== 'hello') calls.push({ method, params, at: Date.now() })
  const reply = (body) => client.socket.write(json({ id, ...body }))
  try {
    if (method !== 'hello' && !client.greeted) throw new Refused('hello_required', 'hello must come first')
    if (method === 'chat.attach') {
      const c = need(params.chat)
      reply({ result: { chat: c.id } })
      c.size = [params.cols, params.rows]
      c.viewers.add(client)
      client.socket.write(output(c.id, Buffer.concat([Buffer.from('\x1bc'), c.buffer])))
      return
    }
    if (method === 'core.shutdown') {
      const busy = [...chats.values()].some((c) => c.agent && ['working', 'needs_you'].includes(c.status))
      if (busy && !params.force) throw new Refused('busy', 'agents are working')
      for (const c of [...chats.values()]) close(c)
      reply({ result: {} })
      server.close()
      try {
        unlinkSync(socketPath)
      } catch {}
      setTimeout(() => process.exit(0), 50)
      return
    }
    if (!Object.hasOwn(methods, method)) throw new Refused('unknown_method', 'no such method')
    reply({ result: methods[method](params, client) })
  } catch (error) {
    reply({ error: { code: error.code ?? 'internal', message: error.message } })
  }
}

const server = createServer((socket) => {
  const client = { socket, greeted: false }
  clients.add(client)
  let buffer = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0)
      if (buffer.length < 4 + length) break
      const kind = buffer[4]
      const body = buffer.subarray(5, 4 + length)
      buffer = buffer.subarray(4 + length)
      if (kind === 0) request(client, JSON.parse(body.toString()))
      else if (kind === 2 && client.greeted) {
        const c = chats.get(body.readUInt32LE(0))
        if (c) input(c, body.subarray(4))
      }
    }
  })
  const gone = () => {
    clients.delete(client)
    for (const c of chats.values()) c.viewers.delete(client)
  }
  socket.on('close', gone)
  socket.on('error', gone)
})

process.on('SIGHUP', () => {})
server.on('error', (error) => {
  console.error('fake core:', error.message)
  process.exit(1)
})
const listen = () =>
  server.listen(socketPath, () => {
    chmodSync(socketPath, 0o600)
    writeFileSync(join(dataDir, 'core.pid'), String(process.pid))
  })
// A socket left by a killed core is removed; a live one is left alone.
if (existsSync(socketPath)) {
  const { connect } = await import('node:net')
  const probe = connect(socketPath)
  probe.on('connect', () => process.exit(0))
  probe.on('error', () => {
    unlinkSync(socketPath)
    listen()
  })
} else listen()
