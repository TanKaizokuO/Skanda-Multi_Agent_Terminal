/// <reference types="vite/client" />
import type { Bridge } from '../shared/bridge'

declare global {
  interface Window {
    app: Bridge
    __test?: Record<string, unknown>
  }
}
