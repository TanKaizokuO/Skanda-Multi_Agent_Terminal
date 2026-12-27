import type { HistoryItem } from '../../shared/protocol'
import { openHistory, scope, search, terminals } from '../actions'
import { age, baseName, tilde } from '../paths'
import { set, useView } from '../store'
import { Icon } from './Icon'

export function History() {
  const core = useView((v) => v.core)
  const current = useView((v) => v.current)
  const open = useView((v) => v.historyOpen)
  const outsideOpen = useView((v) => v.outsideOpen)
  const query = useView((v) => v.query)
  const items = useView((v) => v.history)
  if (!core) return null
  const folder = scope(core, current)
  const mine = items.filter((i) => !i.outside)
  const outside = items.filter((i) => i.outside)
  const showOutside = outsideOpen || (!!query && outside.length > 0)
  const row = (item: HistoryItem) => (
    <button type="button" className="hrow" key={item.key} title={`Resume in ${tilde(item.folder, core.home)}`} onClick={() => void openHistory(item.key)}>
      <span className="nm">
        {item.title}
        {item.command && <code className="sub">{item.command}</code>}
        {item.folder !== folder && <span className="sub">{baseName(item.folder, core.home)}</span>}
      </span>
      <span className="age">{age(item.closedAt)}</span>
    </button>
  )
  return (
    <div className={`history${open ? ' open' : ''}`}>
      <button type="button" className="hhead" aria-expanded={open} title={tilde(folder, core.home)} onClick={() => set({ historyOpen: !open })}>
        <Icon name={open ? 'down' : 'right'} />
        <span>History · {baseName(folder, core.home)}</span>
      </button>
      {open && (
        <>
          <label className="search">
            <Icon name="search" />
            <input
              value={query}
              placeholder="Search names and commands"
              aria-label="Search history"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  search('')
                  terminals.focus()
                } else if (e.key === 'Enter' && items[0]) void openHistory(items[0].key)
              }}
            />
          </label>
          <div className="hlist">
            {mine.length ? mine.map(row) : <div className="empty">{query ? 'No matches.' : 'No old chats here yet.'}</div>}
            {outside.length > 0 && (
              <button type="button" className="hhead" aria-expanded={showOutside} onClick={() => set({ outsideOpen: !outsideOpen })}>
                <Icon name={showOutside ? 'down' : 'right'} />
                <span>Outside this app</span>
              </button>
            )}
            {showOutside && outside.map(row)}
          </div>
        </>
      )}
    </div>
  )
}
