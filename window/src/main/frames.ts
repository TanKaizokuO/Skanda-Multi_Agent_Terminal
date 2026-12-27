/** The frames of docs/PROTOCOL.md: u32 LE length, u8 kind, body. */
export const MAX_FRAME = 8 << 20
export const JSON_FRAME = 0
export const OUTPUT_FRAME = 1
export const INPUT_FRAME = 2

export function jsonFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value))
  const frame = Buffer.allocUnsafe(5 + body.length)
  frame.writeUInt32LE(1 + body.length, 0)
  frame[4] = JSON_FRAME
  body.copy(frame, 5)
  return frame
}

export function inputFrame(chat: number, data: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(9 + data.length)
  frame.writeUInt32LE(5 + data.length, 0)
  frame[4] = INPUT_FRAME
  frame.writeUInt32LE(chat, 5)
  frame.set(data, 9)
  return frame
}

export type FrameHandler = (kind: number, body: Buffer) => void

/** Takes bytes in any pieces and hands out whole frames, joining each frame once. */
export class Decoder {
  private parts: Buffer[] = []
  private size = 0
  private wanted = 4

  constructor(private readonly onFrame: FrameHandler) {}

  /** Throws on a frame that breaks the rules; the connection is then unusable. */
  push(chunk: Buffer): void {
    this.parts.push(chunk)
    this.size += chunk.length
    if (this.size < this.wanted) return
    const all = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts, this.size)
    let at = 0
    this.wanted = 4
    while (all.length - at >= 4) {
      const length = all.readUInt32LE(at)
      if (length === 0 || length > MAX_FRAME) throw new Error(`bad frame length ${length}`)
      if (all.length - at < 4 + length) {
        this.wanted = 4 + length
        break
      }
      this.onFrame(all[at + 4]!, all.subarray(at + 5, at + 4 + length))
      at += 4 + length
    }
    const rest = all.subarray(at)
    this.parts = rest.length ? [rest] : []
    this.size = rest.length
  }
}
