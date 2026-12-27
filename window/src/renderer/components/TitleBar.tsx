import { setTheme } from '../actions'
import { mac } from '../keys'
import { set, useView } from '../store'
import { Icon } from './Icon'

export function TitleBar() {
  const theme = useView((v) => v.theme)
  const maximized = useView((v) => v.maximized)
  const themes = (event: React.MouseEvent) => {
    const at = event.currentTarget.getBoundingClientRect()
    set({
      menu: {
        x: at.right - 190,
        y: at.bottom + 4,
        items: (['system', 'light', 'dark'] as const).map((choice) => ({
          label: `${{ system: 'Follow the system', light: 'Light', dark: 'Dark' }[choice]}${choice === theme ? '  ✓' : ''}`,
          run: () => setTheme(choice),
        })),
      },
    })
  }
  return (
    <header id="titlebar">
      <span className="t">Skanda</span>
      <span className="wb">
        <button type="button" className="iconbtn" aria-label="Theme" title="Theme" onClick={themes}>
          <Icon name="theme" />
        </button>
        <button type="button" className="iconbtn" aria-label="Settings" title={`Settings (${mac ? '⌘,' : 'Ctrl+,'})`} onClick={() => set({ dialog: { type: 'settings' }, menu: null, details: false })}>
          <Icon name="gear" />
        </button>
        {!mac && (
          <>
            <button type="button" className="iconbtn" aria-label="Minimise window" title="Minimise" onClick={() => window.app.window('minimize')}>
              <Icon name="min" />
            </button>
            <button type="button" className="iconbtn" aria-label="Maximise window" title={maximized ? 'Restore' : 'Maximise'} onClick={() => window.app.window('maximize')}>
              <Icon name={maximized ? 'restore' : 'max'} />
            </button>
            <button type="button" className="iconbtn close" aria-label="Close window" title="Close" onClick={() => window.app.window('close')}>
              <Icon name="x" />
            </button>
          </>
        )}
      </span>
    </header>
  )
}
