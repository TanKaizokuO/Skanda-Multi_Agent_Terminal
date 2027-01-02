/** Reads the theme file the user picked: the page has no files, and gets only the text and the name. */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ThemeFile } from '../shared/bridge'

export const THEME_MAX = 64 * 1024

export async function readThemeFile(path: string): Promise<ThemeFile> {
  const name = basename(path)
  try {
    // A pipe or a device would never end, or never answer.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) return { name, error: 'It is not a file.' }
      const buffer = Buffer.alloc(THEME_MAX + 1)
      let length = 0
      for (let read = 1; read && length < buffer.length; length += read) read = (await file.read(buffer, length, buffer.length - length)).bytesRead
      if (length > THEME_MAX) return { name, error: 'It is larger than 64 KiB, which no theme file is.' }
      return { name, text: buffer.toString('utf8', 0, length) }
    } finally {
      await file.close()
    }
  } catch {
    return { name, error: 'It cannot be read.' }
  }
}
