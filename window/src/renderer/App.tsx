import { lazy, Suspense, useEffect, useRef } from 'react'
import { terminals } from './actions'
import { FirstLaunch, NoChats, Problem } from './components/Blank'
import { ControlMark } from './components/Control'
import { Find } from './components/Find'
import { Overlays } from './components/Overlays'
import { LimitQuestion } from './components/Accounts'
import { Panes } from './components/Panes'
import { Sidebar } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { Question } from './components/Tools'
import { TopLine } from './components/TopLine'
import { mac } from './keys'
import { useView } from './store'

// Loaded when first asked for, with what reads the files.
const Files = lazy(() => import('./components/Files'))
/** The list takes the keyboard as it appears. */
const takeKeys = (room: HTMLElement | null) => room?.querySelector<HTMLElement>('#files')?.focus()

export function App() {
  const connection = useView((v) => v.connection)
  const ready = useView((v) => v.core !== null)
  const first = useView((v) => v.core !== null && !v.core.mainFolder)
  const problem = connection.state === 'lost' ? connection.problem : null
  return (
    <div id="win" className={mac ? 'mac' : ''}>
      <TitleBar />
      <ControlMark />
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
  const files = useView((v) => v.filesOpen)
  useEffect(() => terminals.mount(host.current!), [])
  return (
    <main id="main" className={`${hidden ? 'wide' : ''}${files ? ' listing' : ''}`}>
      {ready && (chat || hidden) && <TopLine />}
      <Find />
      <Question />
      <LimitQuestion />
      <Panes host={host} hidden={!chat} />
      {chosen && !chat && connected && <NoChats />}
      {!connected && <div className="waiting">{ready ? 'Reconnecting…' : ''}</div>}
      {files && (
        <Suspense fallback={null}>
          <div className="filesroom" ref={takeKeys}>
            <Files />
          </div>
        </Suspense>
      )}
    </main>
  )
}
