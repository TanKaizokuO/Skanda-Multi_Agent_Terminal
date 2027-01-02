import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { PORT_MESSAGE } from '../shared/bridge'
import { start, terminals } from './actions'
import { App } from './App'
import { installKeys, watchKeys } from './keys'
import { watchPulls } from './pulls'
import { get, set } from './store'

window.addEventListener('message', (event) => {
  if (event.source === window && event.data === PORT_MESSAGE && event.ports[0]) terminals.setPort(event.ports[0])
})
// A file dropped on the window must not replace the page.
window.addEventListener('dragover', (event) => event.preventDefault())
window.addEventListener('drop', (event) => {
  event.preventDefault()
  // What was dragged may be gone by now, and then does not say that its drag has ended.
  set({ dragged: false })
})

installKeys()
watchKeys()
void terminals.loadFonts()
const root = createRoot(document.getElementById('root')!)
flushSync(() => root.render(<App />))
watchPulls()
void start()

if (window.app.testing) {
  window.__test = {
    view: get,
    report: () => terminals.report(),
    terminal: (chat?: number) => (chat === undefined ? terminals.active : terminals.terminal(chat)),
    pictures: (chat: number) => terminals.pictures(chat),
    screen: (chat?: number) => {
      const term = chat === undefined ? terminals.active : terminals.terminal(chat)
      if (!term) return ''
      const buffer = term.buffer.active
      return Array.from({ length: term.rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? '').join('\n')
    },
    size: (chat?: number) => {
      const term = chat === undefined ? terminals.active : terminals.terminal(chat)
      return term && { cols: term.cols, rows: term.rows }
    },
  }
}
