import { useCallback, useEffect, useState } from 'react'
import { api, canStartAgents, type OwnAgent } from '@/lib/own-agents'

const POLL_MS = 1500

export function useOwnAgents() {
  const [enabled, setEnabled] = useState(false)
  const [agents, setAgents] = useState<OwnAgent[]>([])

  const refresh = useCallback(async () => {
    try {
      const text = await (await api('GET', 'agents')).text()
      // The same answer must not re-render the page every poll
      setAgents(prev => JSON.stringify(prev) === text ? prev : JSON.parse(text))
    } catch { /* the viewer is restarting; the next poll tells */ }
  }, [])

  useEffect(() => {
    if (!canStartAgents()) return
    setEnabled(true)
    void refresh()
    const timer = setInterval(refresh, POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { enabled, agents, refresh }
}
