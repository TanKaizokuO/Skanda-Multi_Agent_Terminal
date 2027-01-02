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
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense|third_party_notices)/i.test(f.name))
    .map((f) => readFileSync(join(folder, f.name), 'utf8').trim())

const crates = run('core', 'cargo', 'metadata', '--format-version', '1', '--locked')
  .packages.filter((p) => p.source)
  .map((p) => ({ name: `${p.name} ${p.version}`, license: p.license, by: p.authors.join(', '), texts: texts(dirname(p.manifest_path)) }))
// The data of pdf.js that is built in (window/electron.vite.config.ts), with licenses beside it. Left out is what is not built in.
const pdfData = (folder) =>
  ['cmaps', 'iccs', 'standard_fonts', 'wasm'].map((d) => join(folder, d)).flatMap((d) =>
    readdirSync(d)
      .filter((f) => f.startsWith('LICENSE') && !/LIBERATION|QUICKJS/.test(f))
      .map((f) => `${f}:\n${readFileSync(join(d, f), 'utf8').trim()}`),
  )
const packages = Object.entries(run('window', 'pnpm', 'licenses', 'list', '--prod', '--json')).flatMap(([license, list]) =>
  list.map((p) => ({ name: `${p.name} ${p.versions.join(', ')}`, license, by: p.author ?? '', texts: p.paths.flatMap((path) => [...texts(path), ...(p.name === 'pdfjs-dist' ? pdfData(path) : [])]) })),
)
// The terminal's built-in colours, taken over from their authors. Each file starts with its license line.
const palettes = readdirSync(join(root, 'packaging/palettes')).map((file) => {
  const [head, ...body] = readFileSync(join(root, 'packaging/palettes', file), 'utf8').split('\n\n')
  const [license, by = ''] = head.split('\n').map((line) => line.replace(/^\w+: /, ''))
  return { name: `${file.replace('.txt', '')} terminal colours`, license, by, texts: [body.join('\n\n').trim()] }
})
const all = [...packages, ...crates, ...palettes].sort((a, b) => a.name.localeCompare(b.name))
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
