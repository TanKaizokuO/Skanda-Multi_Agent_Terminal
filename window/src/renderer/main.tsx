import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { PORT_MESSAGE } from '../shared/bridge'
import { start, terminals } from './actions'
import { App } from './App'
import { installKeys } from './keys'
import { get } from './store'

window.addEventListener('message', (event) => {
  if (event.source === window && event.data === PORT_MESSAGE && event.ports[0]) terminals.setPort(event.ports[0])
})
// A file dropped on the window must not replace the page.
window.addEventListener('dragover', (event) => event.preventDefault())
window.addEventListener('drop', (event) => event.preventDefault())

installKeys()
void terminals.loadFonts()
const root = createRoot(document.getElementById('root')!)
flushSync(() => root.render(<App />))
void start()

if (window.app.testing) {
  window.__test = {
    view: get,
    report: () => terminals.report(),
    terminal: () => terminals.active,
    screen: () => {
      const term = terminals.active
      if (!term) return ''
      const buffer = term.buffer.active
      return Array.from({ length: term.rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? '').join('\n')
    },
    size: () => terminals.active && { cols: terminals.active.cols, rows: terminals.active.rows },
  }
}
