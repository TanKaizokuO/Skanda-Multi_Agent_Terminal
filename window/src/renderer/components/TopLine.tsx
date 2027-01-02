import { changeView, closeChat, goToWeb, hasViews, isTalk, keepChanges, toggleFiles, toggleSidebar, viewName } from '../actions'
import { useKey } from '../keys'
import { baseName, tilde } from '../paths'
import { set, useView } from '../store'
import { AccountTag } from './Accounts'
import { Icon } from './Icon'
import { PullTag } from './Pull'
import { Tabs } from './Tabs'

export function TopLine() {
  const chat = useView((v) => v.core?.chats.find((c) => c.id === v.current))
  const home = useView((v) => v.core?.home ?? '')
  const hidden = useView((v) => v.sidebarHidden)
  const details = useView((v) => v.details)
  const sideKey = useKey('sidebar')
  const filesKey = useKey('files')
  const webKey = useKey('web')
  const viewKey = useKey('view')
  const files = useView((v) => v.filesOpen)
  const copy = chat?.copy
  const state = chat?.status === 'needs_you' ? 'needs' : copy?.ready ? 'ready' : ''
  return (
    <div id="topline" className={state}>
      {hidden && (
        <button type="button" className="iconbtn" title={`Show sidebar (${sideKey})`} aria-label="Show sidebar" onClick={toggleSidebar}>
          <Icon name="sidebar" />
        </button>
      )}
      {chat && (
        <>
          <Tabs />
          <span className="path" title={chat.cwd}>
            {tilde(chat.cwd, home)}
          </span>
          <AccountTag chat={chat} />
          <PullTag chat={chat.id} />
          {copy && (
            <button type="button" className="copytag" aria-expanded={details === true} title="Details" onClick={() => set({ details: details !== true, menu: null })}>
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
                <button type="button" className="btn plain" onClick={() => void closeChat(chat.id)}>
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
          {hasViews(chat) && (
            <button type="button" className="viewtag" title={`${isTalk(chat) ? 'Go back to the terminal of this chat' : 'Show this chat as a conversation'} (${viewKey})`} onClick={() => changeView(chat)}>
              <Icon name={isTalk(chat) ? 'chat' : 'words'} />
              {viewName(isTalk(chat) ? 'terminal' : 'talk')}
            </button>
          )}
          <button type="button" className="iconbtn webbtn" title={`Web page (${webKey})`} aria-label="Web page" onClick={goToWeb}>
            <Icon name="web" />
          </button>
          <button type="button" className="iconbtn filesbtn" title={`Files (${filesKey})`} aria-label="Files" aria-pressed={files} onClick={() => (files ? set({ filesOpen: false }) : toggleFiles())}>
            <Icon name="file" />
          </button>
        </>
      )}
    </div>
  )
}
