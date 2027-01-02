/** Settings of how terminals look: their colours for light and for dark, theme files, and the font. */
import { useEffect, useState } from 'react'
import { choosePalette, importTheme, removeTheme, setFont } from '../actions'
import { fontTrouble, monospaceFonts } from '../fonts'
import { useView } from '../store'
import { PALETTES } from '../theme'
import { chosenPalette } from '../themes'

export function TerminalLook() {
  const palettes = useView((v) => v.palettes)
  const themes = useView((v) => v.themes)
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null)
  return (
    <>
      {[false, true].map((dark) => (
        <label className="set" key={String(dark)}>
          <span>{dark ? 'Dark' : 'Light'} terminal colours</span>
          <select value={chosenPalette(dark, palettes, themes)?.name ?? ''} onChange={(e) => choosePalette(dark, e.target.value || undefined)}>
            <option value="">Skanda</option>
            {[...PALETTES, ...themes]
              .filter((p) => p.dark === dark)
              .map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      ))}
      <div className="set">
        <span>
          Theme files
          <small className="long" role="status">
            {said?.message || 'Add terminal colours from a Ghostty or Warp theme'}
          </small>
        </span>
        <button type="button" className="btn" onClick={() => void importTheme().then(setSaid)}>
          Import…
        </button>
      </div>
      {themes.map((theme) => (
        <div className="set saved" key={theme.name}>
          <span>
            {theme.name}
            <small>Imported, {theme.dark ? 'dark' : 'light'}</small>
          </span>
          <button type="button" className="btn" aria-label={`Remove ${theme.name}`} onClick={() => removeTheme(theme.name)}>
            Remove
          </button>
        </div>
      ))}
      <Font />
    </>
  )
}

function Font() {
  const font = useView((v) => v.font)
  const [installed, setInstalled] = useState<string[]>([])
  useEffect(() => {
    // It may have been removed, or installed, since it was last looked at.
    setFont(font)
    void monospaceFonts().then(setInstalled)
  }, [])
  const trouble = font ? fontTrouble(font) : null
  const apply = (name: string) => name.trim() !== font && setFont(name)
  return (
    <div className="set stack">
      <span>
        Terminal font
        <small className="long">
          {trouble
            ? `${font} ${trouble === 'missing' ? 'is not installed' : 'is not a monospace font'}. The bundled font shows instead.`
            : 'Without a choice, the bundled JetBrains Mono'}
        </small>
      </span>
      <span className="picks">
        {installed.length > 0 && (
          <select aria-label="Installed fonts" value={installed.includes(font) ? font : ''} onChange={(e) => setFont(e.target.value)}>
            <option value="">Bundled</option>
            {installed.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <input
          key={font}
          aria-label="Font name"
          placeholder="or type its name"
          defaultValue={font}
          maxLength={100}
          spellCheck={false}
          onBlur={(e) => apply(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && apply(e.currentTarget.value)}
        />
      </span>
    </div>
  )
}
