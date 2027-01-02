import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

/**
 * Production pages get the strict policy. The dev server needs inline scripts, so it does not.
 * `blob:` is for pictures read from files, and the one frame allowed is that of an HTML file (main/html.ts).
 * 'wasm-unsafe-eval' lets the decoders of pictures in the terminal run as WebAssembly; it does not allow eval.
 */
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; frame-src app://shown; base-uri 'none'; form-action 'none'",
      },
    },
  ],
}

/** What pdf.js asks for by name while it draws: character maps, the standard fonts, decoders and colour profiles. */
const pdfData: Plugin = {
  name: 'pdf-data',
  configureServer(server) {
    server.middlewares.use('/assets/pdf/', (request, response, next) => {
      const name = request.url?.slice(1).split('?')[0]
      const file = PDF_DATA.find((f) => f.name === name)
      return file ? void response.end(readFileSync(file.path)) : next()
    })
  },
  generateBundle() {
    for (const { name, path } of PDF_DATA) this.emitFile({ type: 'asset', fileName: `assets/pdf/${name}`, source: readFileSync(path) })
  },
}
const PDF_DATA = ['cmaps', 'standard_fonts', 'wasm', 'iccs'].flatMap((folder) => {
  const from = join(import.meta.dirname, 'node_modules/pdfjs-dist', folder)
  // Scripts in a PDF never run, so their interpreter is left out.
  return readdirSync(from)
    .filter((name) => !/^LICENSE|quickjs|nowasm|^Liberation/.test(name))
    .map((name) => ({ name: `${folder}/${name}`, path: join(from, name) }))
})

export default defineConfig({
  main: { build: { minify: true } },
  preload: {
    build: { minify: true, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    plugins: [react(), csp, pdfData],
    worker: {
      format: 'es',
      // In a folder of their own, by which main/index.ts knows them.
      rollupOptions: { output: { entryFileNames: 'assets/workers/[name]-[hash].js', chunkFileNames: 'assets/workers/[name]-[hash].js' } },
    },
    build: { minify: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  },
})
