import { describe, expect, it } from 'vitest'
import { Decoder, inputFrame, jsonFrame, MAX_FRAME } from '../../src/main/frames'

const collect = () => {
  const seen: [number, Buffer][] = []
  const decoder = new Decoder((kind, body) => seen.push([kind, Buffer.from(body)]))
  return { seen, decoder }
}

describe('frames', () => {
  it('round-trips JSON', () => {
    const { seen, decoder } = collect()
    decoder.push(jsonFrame({ id: 1, method: 'state.get' }))
    expect(seen).toHaveLength(1)
    expect(seen[0]![0]).toBe(0)
    expect(JSON.parse(seen[0]![1].toString())).toEqual({ id: 1, method: 'state.get' })
  })

  it('writes input as kind 2 with the chat id', () => {
    const { seen, decoder } = collect()
    decoder.push(inputFrame(7, Buffer.from('ls\r')))
    expect(seen[0]![0]).toBe(2)
    expect(seen[0]![1].readUInt32LE(0)).toBe(7)
    expect(seen[0]![1].subarray(4).toString()).toBe('ls\r')
  })

  it('copes with frames cut at every byte and glued together', () => {
    const both = Buffer.concat([jsonFrame({ a: 'é中' }), inputFrame(1, Buffer.from([0, 255, 10]))])
    for (let size = 1; size <= both.length; size++) {
      const { seen, decoder } = collect()
      for (let at = 0; at < both.length; at += size) decoder.push(both.subarray(at, at + size))
      expect(seen.map(([kind]) => kind)).toEqual([0, 2])
      expect([...seen[1]![1].subarray(4)]).toEqual([0, 255, 10])
    }
  })

  it('refuses an impossible length', () => {
    const bad = Buffer.alloc(4)
    bad.writeUInt32LE(MAX_FRAME + 1)
    expect(() => collect().decoder.push(bad)).toThrow()
    expect(() => collect().decoder.push(Buffer.alloc(4))).toThrow()
  })
})
