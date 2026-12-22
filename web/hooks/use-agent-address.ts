import { useCallback, useEffect, useState } from 'react'
import { agentPath, sessionAt } from '@/lib/agent-address'
import { ALL_SESSIONS } from '@/lib/all-sessions'

/** Only our own server answers these addresses; an editor's webview has none */
const hasAddress = () => typeof document !== 'undefined' && !!document.querySelector('meta[name="agent-flow-key"]')
const pathNow = () => hasAddress() && window.location.pathname !== '/' ? window.location.pathname : null
const MISSING_MS = 8000

/** The session in focus, kept in step with the page's address */
export function useAgentAddress(
  sessions: ReadonlyArray<{ id: string; label: string }>,
  selected: string | null,
  onMissing: () => void,
) {
  const [focus, setFocused] = useState<string | null>(null)
  /** Address opened before its session is known */
  const [wanted, setWanted] = useState(pathNow)

  const setFocus = useCallback((id: string | null) => { setWanted(null); setFocused(id) }, [])

  useEffect(() => {
    const found = wanted && sessionAt(wanted, sessions.map(s => s.id))
    if (found) setFocus(found)
  }, [wanted, sessions, setFocus])

  useEffect(() => {
    if (!wanted) return
    const timer = setTimeout(onMissing, MISSING_MS)
    return () => clearTimeout(timer)
  }, [wanted, onMissing])

  const known = sessions.find(s => s.id === focus)
  // Another tab was chosen. A session that is merely missing keeps its address: the viewer may be restarting
  useEffect(() => {
    if (known && selected && selected !== ALL_SESSIONS && selected !== known.id) setFocused(null)
  }, [known, selected])

  const title = known?.label
  useEffect(() => {
    if (!hasAddress() || wanted || (focus && title === undefined)) return
    document.title = title ?? 'Agent Flow'
    const path = focus ? agentPath(title ?? '', focus) : '/'
    if (path === window.location.pathname) return
    // A new title for the same session is not a step to go back to
    const renamed = focus && sessionAt(window.location.pathname, [focus])
    window.history[renamed ? 'replaceState' : 'pushState'](null, '', path)
  }, [focus, title, wanted])

  useEffect(() => {
    if (!hasAddress()) return
    const onPop = () => { setFocused(null); setWanted(pathNow()) }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  return { focus, focused: selected === ALL_SESSIONS && known ? known.id : null, setFocus }
}
