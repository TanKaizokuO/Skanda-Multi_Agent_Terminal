/** The pictures of picked elements: files that only the user can read, and that an agent is given the path of. */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const KEPT = 24 * 3600e3
const folder = () => join(app.getPath('userData'), 'picked')

export async function keepPicture(png: Buffer): Promise<string> {
  await dropPictures()
  await mkdir(folder(), { recursive: true, mode: 0o700 })
  const path = join(folder(), `element-${randomUUID()}.png`)
  await writeFile(path, png, { mode: 0o600 })
  return path
}

/** Removes those of more than a day ago. A message that waits may still name a later one. */
export async function dropPictures(): Promise<void> {
  const names = await readdir(folder()).catch(() => [])
  for (const path of names.map((name) => join(folder(), name))) {
    const { mtimeMs } = await stat(path).catch(() => ({ mtimeMs: Date.now() }))
    if (Date.now() - mtimeMs > KEPT) await rm(path, { force: true }).catch(() => {})
  }
}
