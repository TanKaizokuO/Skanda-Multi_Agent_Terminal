import { closeChat, keepChanges, toggleSidebar } from '../actions'
import { KEYS } from '../keys'
import { baseName, tilde } from '../paths'
import { set, useView } from '../store'
import { Icon } from './Icon'
import { Rename } from './Rename'

export function TopLine() {
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const home = useView((v) => v.core?.home ?? '')
  const hidden = useView((v) => v.sidebarHidden)
  const details = useView((v) => v.details)
  const renaming = useView((v) => v.renaming?.where === 'top' && v.renaming.chat === v.current)
  const copy = chat?.copy
  const state = chat?.status === 'needs_you' ? 'needs' : copy?.ready ? 'ready' : ''
  return (
    <div id="topline" className={state}>
      {hidden && (
        <button type="button" className="iconbtn" title={`Show sidebar (${KEYS.sidebar})`} aria-label="Show sidebar" onClick={toggleSidebar}>
          <Icon name="sidebar" />
        </button>
      )}
      {chat && (
        <>
          {renaming ? (
            <span className="name">
              <Rename chat={chat.id} title={chat.title} />
            </span>
          ) : (
            <span className="name" title="Double-click to rename" onDoubleClick={() => set({ renaming: { chat: chat.id, where: 'top' } })}>
              {chat.title}
            </span>
          )}
          <span className="path" title={chat.cwd}>
            {tilde(chat.cwd, home)}
          </span>
          {copy && (
            <button type="button" className="copytag" aria-expanded={details} title="Details" onClick={() => set({ details: !details, menu: null })}>
              <Icon name="copy" />
              separate copy
            </button>
          )}
          {copy && !copy.ready && (
            <span className="note">Another chat is using {baseName(chat.folder, home)}, so this one works on its own copy.</span>
          )}
          {chat.status === 'exited' && (
            <>
              <span className="note">The shell has ended. What it printed is still here.</span>
              <span className="review">
                <button type="button" className="btn plain" onClick={() => closeChat(chat.id)}>
                  Close chat
                </button>
              </span>
            </>
          )}
          {copy?.ready && (
            <span className="review">
              <span className="count">
                <span className="mark ready" aria-hidden="true" />
                {copy.filesChanged} {copy.filesChanged === 1 ? 'file' : 'files'} changed
              </span>
              <button type="button" className="btn plain" onClick={() => set({ dialog: { type: 'discard', chat: chat.id }, details: false })}>
                Discard
              </button>
              <button type="button" className="btn keep" title={`Copy the changes into ${baseName(chat.folder, home)}`} onClick={() => void keepChanges(chat.id)}>
                Keep changes
              </button>
            </span>
          )}
        </>
      )}
    </div>
  )
}
