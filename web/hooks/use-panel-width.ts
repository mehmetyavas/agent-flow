import { useCallback, useEffect, useState } from 'react'
import { CARD } from '@/lib/agent-types'

const KEY = 'agent-flow:panel-width'
/** From this width on the panel is tall and its text larger */
export const LARGE_PANEL = 420
/** Below this the panel is a sheet at the bottom instead of a column at the side */
export const COMPACT_WINDOW = 760
const MARGIN = 12
/** Room for the top bar and the control bar */
export const TOP_BAR = 52
export const BOTTOM_BAR = 76

/** Size of the chat panel: dragged or toggled by the user, kept between visits. An agent's own page opens it wide. */
export function usePanelWidth(page: boolean) {
  const [wanted, setWanted] = useState<number>(CARD.chat.width)
  const [tall, setTall] = useState(false)
  const [win, setWin] = useState({ width: 1280, height: 800 })

  useEffect(() => {
    const measure = () => setWin({ width: window.innerWidth, height: window.innerHeight })
    measure()
    window.addEventListener('resize', measure)
    try {
      const saved = Number(window.localStorage.getItem(KEY))
      if (saved >= CARD.chat.width) setWanted(saved)
    } catch { /* default width */ }
    return () => window.removeEventListener('resize', measure)
  }, [])

  const [onPage, setOnPage] = useState(false)
  useEffect(() => setOnPage(page), [page])

  const setWidth = useCallback((width: number) => {
    const next = Math.round(Math.max(CARD.chat.width, width))
    setWanted(next)
    setOnPage(false)
    try { window.localStorage.setItem(KEY, String(next)) } catch { /* this visit only */ }
  }, [])

  const wide = Math.max(LARGE_PANEL, Math.min(640, win.width * 0.42))
  const compact = win.width < COMPACT_WINDOW
  // The agents keep at least half of the window
  const max = Math.max(CARD.chat.width, win.width * 0.5)
  const width = compact ? win.width - MARGIN * 2 : Math.min(onPage ? Math.max(wanted, wide) : wanted, max)
  const large = compact || width >= LARGE_PANEL
  const sheet = Math.round((win.height - TOP_BAR - BOTTOM_BAR) * (tall ? 1 : 0.55))
  const toggle = useCallback(() => {
    if (compact) setTall(t => !t)
    else setWidth(large ? CARD.chat.width : wide)
  }, [compact, large, setWidth, wide])

  const position: React.CSSProperties = compact
    ? { left: MARGIN, bottom: BOTTOM_BAR, height: sheet }
    : { right: MARGIN, bottom: BOTTOM_BAR, ...(large ? { top: TOP_BAR } : {}) }
  return {
    width, large, compact, expanded: compact ? tall : large, position, setWidth, toggle, windowWidth: win.width,
    /** What the open panel covers of the agents' screen */
    covers: compact ? { right: 0, bottom: sheet + MARGIN } : { right: width + MARGIN * 2, bottom: 0 },
  }
}
