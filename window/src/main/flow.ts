/**
 * Terminal output on its way to the page. All chats share one pipe from the core, so the pipe is never stopped:
 * the echo of a key would wait behind everything another chat prints. Each chat waits for itself instead.
 */

/** Bytes of one chat the page may have and not yet have drawn. */
export const AHEAD = 512 << 10
/** Bytes of one chat that wait here. Beyond it the chat is let go and its replay comes later, which holds as much. */
export const BEHIND = 4 << 20

type Size = { cols: number; rows: number }
type Chat = { size: Size; /** With the page. */ out: number; held: Uint8Array[]; waiting: number; away: boolean }

export class Flow {
  private chats = new Map<number, Chat>()

  constructor(
    private readonly give: (chat: number, bytes: Uint8Array) => void,
    private readonly ask: (method: 'chat.attach' | 'chat.detach', params: { chat: number } & Partial<Size>) => void,
  ) {}

  /** What the page asks of the core, before it is sent. */
  asked(method: unknown, params: unknown): void {
    const { chat: id, cols, rows } = params as { chat: number } & Size
    const chat = this.chats.get(id)
    if (method === 'chat.attach') {
      this.chats.set(id, { size: { cols, rows }, out: chat?.out ?? 0, held: [], waiting: 0, away: false })
    } else if (method === 'chat.resize' && chat) chat.size = { cols, rows }
    else if (method === 'chat.detach') this.chats.delete(id)
  }

  output(id: number, bytes: Uint8Array): void {
    const chat = this.chats.get(id)
    // Sent before the core heard that the page let go of it.
    if (!chat || chat.away) return
    chat.held.push(bytes)
    chat.waiting += bytes.length
    this.pass(id, chat)
    if (chat.waiting <= BEHIND) return
    chat.held = []
    chat.waiting = 0
    chat.away = true
    this.ask('chat.detach', { chat: id })
  }

  /** The page has drawn this much of a chat. */
  drawn(id: number, bytes: number): void {
    const chat = this.chats.get(id)
    if (!chat) return
    chat.out = Math.max(0, chat.out - bytes)
    if (!chat.away) return this.pass(id, chat)
    if (chat.out) return
    // The replay starts by wiping the terminal, so nothing of what was left out is missed.
    chat.away = false
    this.ask('chat.attach', { chat: id, ...chat.size })
  }

  clear(): void {
    this.chats.clear()
  }

  private pass(id: number, chat: Chat): void {
    while (chat.held.length && chat.out < AHEAD) {
      const bytes = chat.held.shift()!
      chat.waiting -= bytes.length
      chat.out += bytes.length
      this.give(id, bytes)
    }
  }
}
