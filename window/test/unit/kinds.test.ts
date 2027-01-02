import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dimensions, kindOf } from '../../src/renderer/kinds'

const sample = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, '../e2e/fixtures', name)))
const bytes = (text: string) => new TextEncoder().encode(text)
const kind = (text: string, name = 'file') => kindOf(bytes(text), name).kind

describe('what a file is', () => {
  const types = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' }
  it.each(Object.entries(types))('a %s is known by its bytes, whatever its name', (ending, mime) => {
    for (const name of [`a.${ending}`, 'a.txt', 'a.pdf', 'a']) expect(kindOf(sample(`small.${ending}`), name)).toEqual({ kind: 'image', mime })
    expect(dimensions(sample(`small.${ending}`), mime)).toEqual([60, 40])
  })

  it('a PDF may have something before it', () => {
    expect(kind('%PDF-1.7\n', 'a.png')).toBe('pdf')
    expect(kind('\n\njunk\n%PDF-1.4\n')).toBe('pdf')
  })

  it('SVG and HTML are known by their first element', () => {
    expect(kind('<svg xmlns="http://www.w3.org/2000/svg"/>', 'a.png')).toBe('svg')
    expect(kind('\ufeff<?xml version="1.0"?>\r\n<!-- <html> -->\r\n<!DOCTYPE svg PUBLIC "a" "b" [<!ENTITY x "y">]>\r\n<svg>')).toBe('svg')
    expect(kind('<!DOCTYPE html>\r\n<title>x</title>')).toBe('html')
    expect(kind('<!-- x -->\n<html lang="en">', 'a.svg')).toBe('html')
    expect(kind('let a = "<svg>"', 'a.js')).toBe('text')
    expect(kind('<svgs>')).toBe('text')
  })

  it('the name settles what the bytes leave open', () => {
    expect(kind('<p>hello', 'A.HTM')).toBe('html')
    expect(kind('graph TD', 'a.mmd')).toBe('mermaid')
    expect(kind('graph TD', 'a.mermaid')).toBe('mermaid')
    expect(kind('graph TD', 'a.txt')).toBe('text')
    expect(kind('# x', 'a.md')).toBe('text')
    expect(kind('', 'a.svg')).toBe('svg')
  })

  it('a long comment without an end does not take long', () => {
    const start = performance.now()
    kind(`<!--${' -->\n<!--'.repeat(450)}`)
    kind('<?'.repeat(2000))
    kind(' '.repeat(4096))
    expect(performance.now() - start).toBeLessThan(200)
  })
})

describe('sizes as the header says them', () => {
  it('a PNG that claims to be huge', () => {
    const png = sample('small.png').slice()
    new DataView(png.buffer).setUint32(16, 60000)
    new DataView(png.buffer).setUint32(20, 60000)
    expect(dimensions(png, 'image/png')).toEqual([60000, 60000])
  })

  it('what has no size gives none', () => {
    expect(dimensions(bytes('\u00ff'), 'image/jpeg')).toBeNull()
    expect(dimensions(bytes('nothing'), 'image/avif')).toBeNull()
  })
})
