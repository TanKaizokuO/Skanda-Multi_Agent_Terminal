/** Opening a folder in the file manager or in an editor found on this computer. */
import { shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Editor } from '../shared/bridge'

/** Command on Linux, app on macOS, program below the usual folders on Windows. */
const KNOWN = [
  { id: 'code', name: 'VS Code', commands: ['code'], app: 'Visual Studio Code', exe: 'Microsoft VS Code\\Code.exe' },
  { id: 'cursor', name: 'Cursor', commands: ['cursor'], app: 'Cursor', exe: 'cursor\\Cursor.exe' },
  { id: 'windsurf', name: 'Windsurf', commands: ['windsurf'], app: 'Windsurf', exe: 'Windsurf\\Windsurf.exe' },
  { id: 'codium', name: 'VSCodium', commands: ['codium'], app: 'VSCodium', exe: 'VSCodium\\VSCodium.exe' },
  { id: 'zed', name: 'Zed', commands: ['zed', 'zeditor'], app: 'Zed', exe: 'Zed\\Zed.exe' },
  { id: 'sublime', name: 'Sublime Text', commands: ['subl'], app: 'Sublime Text', exe: 'Sublime Text\\sublime_text.exe' },
]
type Known = (typeof KNOWN)[number]

function places(editor: Known): string[] {
  if (process.platform === 'darwin') return ['/Applications', join(homedir(), 'Applications')].map((dir) => join(dir, `${editor.app}.app`))
  if (process.platform === 'win32') {
    const { LOCALAPPDATA, ProgramFiles } = process.env
    return [LOCALAPPDATA && join(LOCALAPPDATA, 'Programs'), ProgramFiles].flatMap((dir) => (dir ? [join(dir, editor.exe)] : []))
  }
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  return dirs.flatMap((dir) => editor.commands.map((command) => join(dir, command)))
}

const found = (editor: Known): string | undefined => places(editor).find((path) => existsSync(path))

export const editors = (): Editor[] => KNOWN.filter(found).map(({ id, name }) => ({ id, name }))

/** Only ever opens folders: a file would be run or shown by whatever claims it. */
export async function openFolder(path: unknown, editor: unknown): Promise<boolean> {
  if (typeof path !== 'string' || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) return false
  if (editor === null) {
    // macOS would start an app, which is a folder too.
    if (process.platform === 'darwin' && /\.app\/?$/i.test(path)) shell.showItemInFolder(path)
    else return (await shell.openPath(path)) === ''
    return true
  }
  const program = KNOWN.filter((k) => k.id === editor).map(found)[0]
  if (!program) return false
  const [command, args] = process.platform === 'darwin' ? ['open', ['-a', program, path]] : [program, [path]]
  return new Promise((done) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.once('error', () => done(false))
    child.once('spawn', () => {
      child.unref()
      done(true)
    })
  })
}
