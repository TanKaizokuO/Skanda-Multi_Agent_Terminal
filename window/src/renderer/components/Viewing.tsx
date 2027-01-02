/** What the viewers share: the line of buttons under them, and how they take the keyboard. */
import { useEffect, type ReactNode, type RefObject } from 'react'

export const Bar = ({ about, children }: { about?: string; children?: ReactNode }) => (
  <div className="bar" role="toolbar" aria-label="View">
    {about && <span className="about">{about}</span>}
    {children}
  </div>
)

/** A viewer is loaded after its pane got the keyboard, which then waits for it there. */
export function useKeyboard(viewer: RefObject<HTMLElement | null>, there = true): void {
  useEffect(() => {
    const own = viewer.current
    if (own && own.closest('.filebody') === document.activeElement) own.focus()
  }, [viewer, there])
}

/** Keys that zoom, alone as in other viewers: with Ctrl they set the size of the app's text. */
export function zoomKey(event: React.KeyboardEvent): 'in' | 'out' | 'fit' | 'actual' | null {
  if (event.ctrlKey || event.altKey || event.metaKey || (event.target as Element).closest('input')) return null
  return ({ '+': 'in', '=': 'in', '-': 'out', '0': 'fit', '1': 'actual' } as const)[event.key] ?? null
}

/** Ctrl with the wheel zooms. React's own listener could not keep the pane from scrolling. */
export function useWheel(viewer: RefObject<HTMLElement | null>, zoom: (by: 'in' | 'out') => void): void {
  useEffect(() => {
    const own = viewer.current
    const turn = (event: WheelEvent) => {
      if (!event.ctrlKey || !event.deltaY) return
      event.preventDefault()
      zoom(event.deltaY < 0 ? 'in' : 'out')
    }
    own?.addEventListener('wheel', turn, { passive: false })
    return () => own?.removeEventListener('wheel', turn)
  })
}
