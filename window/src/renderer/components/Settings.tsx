import { useState } from 'react'
import type { Awake } from '../../shared/protocol'
import { chooseMainFolder, closeOverlays, setAwake, setFontSize, setNotifications, setProgramsCopy, setTheme } from '../actions'
import { ACTIONS, FIXED, keyLabel, mac, setKey, type Action } from '../keys'
import { tilde } from '../paths'
import { useView } from '../store'
import { FONT_SIZE } from '../theme'
import { AccountSettings } from './Accounts'
import { Icon } from './Icon'
import { Scrim } from './Overlays'
import { SavedEntries } from './SavedEntries'
import { TerminalLook } from './TerminalLook'
import { ToolSettings } from './Tools'

const THEMES = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const

const AWAKE = [
  ['never', 'Never'],
  ['working', 'While agents work'],
  ['always', 'Always'],
] as const

export function Settings() {
  const core = useView((v) => v.core)!
  const theme = useView((v) => v.theme)
  const size = useView((v) => v.fontSize)
  const notifications = useView((v) => v.notifications)
  const programsCopy = useView((v) => v.programsCopy)
  return (
    <Scrim label="Settings" className="settings">
      <header>
        <h2>Settings</h2>
        <button type="button" className="iconbtn" aria-label="Close settings" title="Close (Esc)" autoFocus onClick={closeOverlays}>
          <Icon name="x" />
        </button>
      </header>
      <div className="body">
        <div className="set">
          <span>
            Main folder
            <small title={core.mainFolder ?? ''}>{tilde(core.mainFolder ?? core.home, core.home)}</small>
          </span>
          <button type="button" className="btn" onClick={() => void chooseMainFolder()}>
            Choose…
          </button>
        </div>
        <div className="set">
          <span>Text size</span>
          <span className="picks">
            <button type="button" className="btn" aria-label="Smaller text" onClick={() => setFontSize(size - 1)}>
              −
            </button>
            <button type="button" className="btn size" title={`Back to ${FONT_SIZE}`} aria-label={`Text size ${size}`} onClick={() => setFontSize(FONT_SIZE)}>
              {size}
            </button>
            <button type="button" className="btn" aria-label="Bigger text" onClick={() => setFontSize(size + 1)}>
              +
            </button>
          </span>
        </div>
        <div className="set">
          <span>Theme</span>
          <span className="picks">
            {THEMES.map(([id, name]) => (
              <button type="button" className="btn" key={id} aria-pressed={theme === id} onClick={() => setTheme(id)}>
                {name}
              </button>
            ))}
          </span>
        </div>
        <TerminalLook />
        <div className="set">
          <span>
            Notifications
            <small>When an agent finishes or needs you, and Skanda is not in front</small>
          </span>
          <button type="button" role="switch" className="switch" aria-label="Notifications" aria-checked={notifications} onClick={() => setNotifications(!notifications)} />
        </div>
        <div className="set stack">
          <span>
            Keep the computer awake
            <small>{awakeNote(core.awake)}</small>
          </span>
          <span className="picks" role="group" aria-label="Keep the computer awake">
            {AWAKE.map(([id, name]) => (
              <button type="button" className="btn" key={id} disabled={!core.awake} aria-pressed={core.awake?.mode === id} onClick={() => void setAwake(id)}>
                {name}
              </button>
            ))}
          </span>
        </div>
        <div className="set">
          <span>
            Copying by programs
            <small>Programs in a terminal may put text on the clipboard. They can never read it.</small>
          </span>
          <button type="button" role="switch" className="switch" aria-label="Copying by programs" aria-checked={programsCopy} onClick={() => setProgramsCopy(!programsCopy)} />
        </div>
        <AccountSettings />
        <SavedEntries />
        <ToolSettings />
        <h3>Keys</h3>
        {ACTIONS.map((action) => (
          <Key key={action.id} action={action} />
        ))}
        {FIXED.map(([name, key]) => (
          <div className="set key" key={name}>
            <span>{name}</span>
            <kbd>{key}</kbd>
          </div>
        ))}
      </div>
    </Scrim>
  )
}

function awakeNote(awake: Awake | undefined): string {
  if (!awake) return 'An older Skanda still runs in the background. Restart the computer to use this.'
  if (awake.problem) return `This did not work: ${awake.problem}.`
  return 'A closed lid still sleeps. With swayidle on Linux, the screen then stays on and unlocked'
}

/** A key with a letter of the user's choice. The keys held with it stay, so that no shell key is ever taken. */
function Key({ action }: { action: Action }) {
  const [asking, setAsking] = useState(false)
  const label = useView((v) => keyLabel(action.id, v.keys))
  return (
    <div className="set key">
      <span>{action.name}</span>
      <button
        type="button"
        className="keybtn"
        aria-label={`Change the key for ${action.name}, now ${label}`}
        title="Change this key"
        onClick={() => setAsking(true)}
        onBlur={() => setAsking(false)}
        onKeyDown={(e) => {
          if (!asking || !/^[a-z]$/i.test(e.key)) return
          e.preventDefault()
          e.stopPropagation()
          setKey(action.id, e.key.toLowerCase())
          setAsking(false)
        }}
      >
        <kbd>{asking ? `${mac ? '⌘' : 'Ctrl+Shift+'} press a letter` : label}</kbd>
      </button>
    </div>
  )
}
