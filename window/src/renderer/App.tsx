import { useEffect, useRef } from 'react'
import { terminals } from './actions'
import { FirstLaunch, NoChats, Problem } from './components/Blank'
import { Find } from './components/Find'
import { Overlays } from './components/Overlays'
import { Panes } from './components/Panes'
import { Sidebar } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { Question } from './components/Tools'
import { TopLine } from './components/TopLine'
import { mac } from './keys'
import { useView } from './store'

export function App() {
  const connection = useView((v) => v.connection)
  const ready = useView((v) => v.core !== null)
  const first = useView((v) => v.core !== null && !v.core.mainFolder)
  const problem = connection.state === 'lost' ? connection.problem : null
  return (
    <div id="win" className={mac ? 'mac' : ''}>
      <TitleBar />
      {problem ? <Problem message={problem} /> : first ? <FirstLaunch /> : null}
      <div id="appbody" hidden={!!problem || first}>
        {ready && <Sidebar />}
        <Main />
      </div>
      <Overlays />
    </div>
  )
}

function Main() {
  const host = useRef<HTMLDivElement>(null)
  const hidden = useView((v) => v.sidebarHidden)
  const chat = useView((v) => v.current !== null)
  const ready = useView((v) => v.core !== null)
  const connected = useView((v) => v.connection.state === 'connected')
  const chosen = useView((v) => !!v.core?.mainFolder)
  useEffect(() => terminals.mount(host.current!), [])
  return (
    <main id="main" className={hidden ? 'wide' : ''}>
      {ready && (chat || hidden) && <TopLine />}
      <Find />
      <Question />
      <Panes host={host} hidden={!chat} />
      {chosen && !chat && connected && <NoChats />}
      {!connected && <div className="waiting">{ready ? 'Reconnecting…' : ''}</div>}
    </main>
  )
}
