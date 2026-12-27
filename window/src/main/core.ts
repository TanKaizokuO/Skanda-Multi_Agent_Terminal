/**
 * The link to the core: starts it when nobody listens, speaks the protocol,
 * reconnects. Holds no app rules.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { homedir } from 'node:os'
import type { Connection } from '../shared/bridge'
import type { CoreEvent } from '../shared/protocol'
import { withoutAppImage } from './appimage'
import { Decoder, inputFrame, jsonFrame, JSON_FRAME, OUTPUT_FRAME } from './frames'

/** How long the core may be unreachable before the window says so. */
const PATIENCE = 3000
const DELAYS = [10, 15, 25, 40, 60, 100, 160, 250, 400, 650, 1000]

/**
 * A process started from here inherits many of the window's open files, among them its
 * connection to the display. The core outlives the window, so they are closed first.
 */
const CLOSE_AND_RUN =
  'for f in /proc/self/fd/* /dev/fd/*; do n=${f##*/}; case $n in ""|*[!0-9]*) ;; *) [ "$n" -gt 2 ] && eval "exec $n>&-" 2>/dev/null ;; esac; done; exec "$0" "$@"'

function command(binary: string, args: string[]): [string, string[]] {
  if (process.platform === 'win32' || !existsSync('/bin/bash')) return [binary, args]
  // -p: no start-up files and nothing from BASH_ENV runs here.
  return ['/bin/bash', ['-p', '-c', CLOSE_AND_RUN, binary, ...args]]
}

export type CoreOptions = {
  binary: string | null
  socket?: string
  dataDir?: string
  logFile: string
  onEvent(event: CoreEvent): void
  onOutput(chat: number, bytes: Buffer): void
  onStatus(status: Connection): void
}

export class CoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

type Pending = { resolve(value: unknown): void; reject(error: CoreError): void }

export class CoreLink {
  status: Connection = { state: 'connecting' }
  private socket: Socket | null = null
  private child: ChildProcess | null = null
  private pending = new Map<number, Pending>()
  private lastId = 0
  private attempts = 0
  private downSince = Date.now()
  private timer: NodeJS.Timeout | null = null
  private path: string | null = null
  private stopped = false
  private paused = false
  private spawnProblem: string | null = null

  constructor(private readonly options: CoreOptions) {}

  start(): void {
    void this.open()
  }

  /** Gives up on the core for good; used when the window is going away. */
  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.socket?.destroy()
    this.socket = null
  }

  retry(): void {
    if (this.stopped || this.status.state === 'connected') return
    if (this.timer) clearTimeout(this.timer)
    this.attempts = 0
    this.downSince = Date.now()
    this.spawnProblem = null
    this.child = null
    this.setStatus({ state: 'connecting' })
    void this.open()
  }

  request(method: string, params: unknown): Promise<unknown> {
    const socket = this.socket
    if (!socket || (this.status.state !== 'connected' && method !== 'hello')) {
      return Promise.reject(new CoreError('disconnected', 'The core is not connected.'))
    }
    const id = ++this.lastId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      socket.write(jsonFrame({ id, method, params }))
    })
  }

  input(chat: number, data: Uint8Array): void {
    if (this.status.state === 'connected') this.socket?.write(inputFrame(chat, data))
  }

  /** Stops reading so that the core holds output back, and reads again. */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return
    this.paused = paused
    if (paused) this.socket?.pause()
    else this.socket?.resume()
  }

  private setStatus(status: Connection): void {
    this.status = status
    this.options.onStatus(status)
  }

  private socketPath(): Promise<string> {
    if (this.path) return Promise.resolve(this.path)
    const { binary, socket } = this.options
    if (socket) return Promise.resolve((this.path = socket))
    return new Promise((resolve, reject) => {
      // The first run after an install can be slow: macOS looks through the program before.
      execFile(binary!, ['--print-socket'], { timeout: 30000, windowsHide: true }, (error, stdout) => {
        const path = stdout?.trim()
        if (error || !path) reject(new Error(error?.message ?? 'the core did not name its socket'))
        else resolve((this.path = path))
      })
    })
  }

  private async open(): Promise<void> {
    if (this.stopped) return
    const { binary } = this.options
    if (!binary || !existsSync(binary)) {
      this.spawnProblem = `The core program was not found${binary ? ` at ${binary}` : ''}.`
      return this.failed()
    }
    let path: string
    try {
      path = await this.socketPath()
    } catch (error) {
      this.spawnProblem = `The core program could not be run: ${(error as Error).message}`
      return this.failed()
    }
    if (this.stopped) return
    const socket = connect(path)
    socket.once('connect', () => void this.connected(socket))
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (this.socket === socket) return // the close handler reports it
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') this.startCore()
      this.failed()
    })
  }

  private startCore(): void {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return
    const { binary, socket, dataDir, logFile } = this.options
    const args = [...(socket ? ['--socket', socket] : []), ...(dataDir ? ['--data-dir', dataDir] : [])]
    const env = { ...withoutAppImage(process.env) }
    // Set by the window toolkit for itself; the user's shells must not inherit them.
    delete env.CHROME_DESKTOP
    if (env.ORIGINAL_XDG_CURRENT_DESKTOP) {
      env.XDG_CURRENT_DESKTOP = env.ORIGINAL_XDG_CURRENT_DESKTOP
      delete env.ORIGINAL_XDG_CURRENT_DESKTOP
    }
    let log: number | 'ignore' = 'ignore'
    try {
      log = openSync(logFile, 'w', 0o600)
    } catch {
      // Without a log the core still starts.
    }
    // Detached and with no pipe to us, so that it outlives the window.
    const child = spawn(...command(binary!, args), { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', log], cwd: homedir(), env })
    child.on('error', (error) => (this.spawnProblem = `The core program could not be started: ${error.message}`))
    child.on('exit', (code) => {
      if (code) this.spawnProblem = `The core stopped as it started (code ${code}). ${lastLine(logFile)}`
    })
    child.unref()
    if (typeof log === 'number') closeSync(log)
    this.child = child
  }

  private async connected(socket: Socket): Promise<void> {
    if (this.stopped) return void socket.destroy()
    this.socket = socket
    this.paused = false
    const decoder = new Decoder((kind, body) => this.frame(kind, body))
    socket.on('data', (chunk: Buffer) => {
      try {
        decoder.push(chunk)
      } catch {
        socket.destroy()
      }
    })
    socket.once('close', () => this.lost(socket))
    try {
      await this.request('hello', { protocol: 1 })
    } catch (error) {
      if (this.socket !== socket) return
      this.spawnProblem = `The core refused this window: ${(error as Error).message}`
      return void socket.destroy()
    }
    if (this.socket !== socket) return
    this.attempts = 0
    this.spawnProblem = null
    this.setStatus({ state: 'connected' })
  }

  private frame(kind: number, body: Buffer): void {
    if (kind === OUTPUT_FRAME) {
      if (body.length >= 4) this.options.onOutput(body.readUInt32LE(0), body.subarray(4))
      return
    }
    if (kind !== JSON_FRAME) return
    const message = JSON.parse(body.toString()) as {
      id?: number
      result?: unknown
      error?: { code: string; message: string }
      event?: string
    }
    if (typeof message.event === 'string') return this.options.onEvent(message as unknown as CoreEvent)
    const pending = this.pending.get(message.id!)
    if (!pending) return
    this.pending.delete(message.id!)
    if (message.error) pending.reject(new CoreError(message.error.code, message.error.message))
    else pending.resolve(message.result)
  }

  private lost(socket: Socket): void {
    if (this.socket !== socket) return
    this.socket = null
    for (const p of this.pending.values()) p.reject(new CoreError('disconnected', 'The core went away.'))
    this.pending.clear()
    if (this.status.state === 'connected') {
      this.downSince = Date.now()
      this.child = null
    }
    this.failed()
  }

  private failed(): void {
    if (this.stopped) return
    const tooLong = Date.now() - this.downSince > PATIENCE
    const problem =
      this.spawnProblem ?? (tooLong ? 'The core does not answer. ' + lastLine(this.options.logFile) : null)
    this.setStatus({ state: 'lost', problem: problem?.trim() ?? null })
    if (this.timer) clearTimeout(this.timer)
    const delay = DELAYS[Math.min(this.attempts++, DELAYS.length - 1)]! * (tooLong ? 2 : 1)
    this.timer = setTimeout(() => void this.open(), delay)
  }
}

function lastLine(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim().split('\n').pop()?.slice(0, 300) ?? ''
  } catch {
    return ''
  }
}
