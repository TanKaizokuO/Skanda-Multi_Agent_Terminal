import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

/**
 * Production pages get the strict policy. The dev server needs inline scripts, so it does not.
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
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      },
    },
  ],
}

export default defineConfig({
  main: { build: { minify: true } },
  preload: {
    build: { minify: true, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    plugins: [react(), csp],
    build: { minify: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  },
})
