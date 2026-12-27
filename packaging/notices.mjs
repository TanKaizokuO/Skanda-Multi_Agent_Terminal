// Writes THIRD-PARTY-NOTICES.txt: the licenses of everything built into the app.
// Electron and Chromium bring their own files. Usage: node packaging/notices.mjs
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dirname, '..')
const run = (cwd, command, ...args) =>
  JSON.parse(execFileSync(command, args, { cwd: join(root, cwd), encoding: 'utf8', maxBuffer: 1 << 28 }))
const texts = (folder) =>
  readdirSync(folder, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(f.name))
    .map((f) => readFileSync(join(folder, f.name), 'utf8').trim())

const crates = run('core', 'cargo', 'metadata', '--format-version', '1', '--locked')
  .packages.filter((p) => p.source)
  .map((p) => ({ name: `${p.name} ${p.version}`, license: p.license, by: p.authors.join(', '), texts: texts(dirname(p.manifest_path)) }))
const packages = Object.entries(run('window', 'pnpm', 'licenses', 'list', '--prod', '--json')).flatMap(([license, list]) =>
  list.map((p) => ({ name: `${p.name} ${p.versions.join(', ')}`, license, by: p.author ?? '', texts: p.paths.flatMap(texts) })),
)
const all = [...packages, ...crates].sort((a, b) => a.name.localeCompare(b.name))
const seen = new Map()
const parts = all.map((p) => {
  const body = p.texts.map((t) => {
    if (seen.has(t)) return `(same text as ${seen.get(t)})`
    seen.set(t, p.name)
    return t
  })
  if (!body.length) console.error(`no license file: ${p.name} (${p.license})`)
  return `${'='.repeat(78)}\n${p.name}\nLicense: ${p.license}${p.by ? `\nBy: ${p.by}` : ''}\n\n${body.join('\n\n')}\n`
})
const head = 'Skanda includes the software below. Each part keeps its own license.\nSQLite, also included, is in the public domain.\n\n'
writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), head + parts.join('\n'))
console.log(`${all.length} parts`)
