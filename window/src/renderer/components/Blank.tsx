import { chooseMainFolder, newChat } from '../actions'
import { useKey } from '../keys'
import { tilde } from '../paths'
import { useView } from '../store'
import { Art } from './Art'

export function NoChats() {
  const core = useView((v) => v.core)!
  const newKey = useKey('newChat')
  return (
    <div className="blank">
      <Art kind="lens" />
      <h1>No open chats</h1>
      <p>
        A new chat is a plain terminal in <code>{tilde(core.mainFolder ?? core.home, core.home)}</code>. Go to a folder
        with <code>cd</code>, then type <code>claude</code> or <code>codex</code>.
      </p>
      <button type="button" className="btn primary" autoFocus onClick={() => void newChat()}>
        New chat
      </button>
      <p className="faint">
        or press <kbd>{newKey}</kbd>
      </p>
    </div>
  )
}

export function FirstLaunch() {
  const home = useView((v) => v.core?.home ?? '')
  return (
    <div id="first">
      <div className="blank">
        <div className="vista">
          <Art kind="horizon" />
        </div>
        <h1>Choose your main folder</h1>
        <p>New chats start here. Usually it is the folder that holds your code folders. There is nothing else to set up.</p>
        <button type="button" className="btn primary" autoFocus onClick={() => void chooseMainFolder()}>
          Choose folder…
        </button>
        <button type="button" className="quiet-link" title={home} onClick={() => void chooseMainFolder(home)}>
          or use your home folder
        </button>
      </div>
    </div>
  )
}

export function Problem({ message }: { message: string }) {
  return (
    <div id="first">
      <div className="blank">
        <Art kind="lens" />
        <h1>The core could not start</h1>
        <p>The part of the app that runs your shells is not answering. The window keeps trying.</p>
        <p role="alert">{message}</p>
        <button type="button" className="btn primary" autoFocus onClick={() => window.app.retry()}>
          Try again
        </button>
      </div>
    </div>
  )
}
