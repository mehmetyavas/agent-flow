'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { vscodeBridge, type ConnectionStatus, type AgentEvent, type SessionInfo } from '@/lib/vscode-bridge'
import { SimulationEvent } from '@/lib/agent-types'
import { jobsFromEvents, mergeJobs, requestsFromEvents } from '@/lib/job-history'
import type { AgentJob } from '@/lib/bridge-types'
import { eventStaysClosed, loadClosed, saveClosed, staysClosed, withClosedAgents, type Closed } from '@/lib/closed-agents'
import { hiddenAsWaiting, loadShowWaiting, saveShowWaiting } from '@/lib/waiting-sessions'
import { ALL_SESSIONS, mergeSessions, scopedId, sessionOf, toSharedEvent, unscoped } from '@/lib/all-sessions'

/** Wait for the replayed histories before merging them, so they play in order */
const MERGE_DELAY_MS = 400

function labelEvent(session: SessionInfo, time = 0): SimulationEvent {
  return {
    time, type: 'agent_label', sessionId: ALL_SESSIONS,
    payload: { name: scopedId(session.id, 'orchestrator'), label: session.label },
  }
}

interface BridgeHookResult {
  isVSCode: boolean
  connectionStatus: ConnectionStatus
  /** Events received from VS Code extension, converted to SimulationEvent format */
  pendingEvents: readonly SimulationEvent[]
  /** Call after consuming events to clear the queue */
  consumeEvents: () => void
  /** Whether to show mock data (standalone mode or explicit config) */
  useMockData: boolean
  /** Whether CLAUDE_CODE_DISABLE_1M_CONTEXT=1 is set — caps context window to 200k */
  disable1MContext: boolean
  /** Open a file in the VS Code editor */
  bridgeOpenFile: (filePath: string, line?: number) => void
  /** Clear dead agents (ids as on the canvas) off the screen */
  dismissAgents: (ids: string[]) => void
  /** Every sub-agent job of a session, finished and cleared ones included */
  getJobs: (sessionId: string) => AgentJob[]
  /** Known sessions from the extension */
  sessions: SessionInfo[]
  /** Currently selected session ID */
  selectedSessionId: string | null
  /** Select a session to view (does not flush events — call flushSessionEvents after state swap). */
  selectSession: (sessionId: string | null) => void
  /** Flush buffered events for a session into pending. Call from useLayoutEffect after state swap. */
  flushSessionEvents: (sessionId: string, fromIndex?: number) => void
  /** Get the current event count for a session (for save/restore) */
  getSessionEventCount: (sessionId: string) => number
  /** Ref to the currently selected session ID — updated synchronously, not via React state */
  selectedSessionIdRef: React.RefObject<string | null>
  /** Session IDs that have received events while not selected */
  sessionsWithActivity: Set<string>
  /** Changes when the shared view has to be rebuilt (a session was closed or came back) */
  sharedViewVersion: number
  /** Close a session on this screen. `live`: it keeps running, so only showClosed brings it back */
  removeSession: (sessionId: string, live?: boolean) => void
  /** How many sessions are closed on this screen */
  closedCount: number
  /** Bring every closed session back */
  showClosed: () => void
  /** Whether open sessions without recent work are on screen */
  showWaiting: boolean
  /** How many there are, shown or not */
  waitingCount: number
  setShowWaiting: (show: boolean) => void
}

/**
 * Connects the VS Code bridge to the React app.
 * When running standalone, returns useMockData=true and no events.
 * When inside VS Code, receives events and forwards control commands.
 *
 * Supports multi-session: events are buffered per-session so switching
 * sessions replays the correct event history.
 */
export function useVSCodeBridge(): BridgeHookResult {
  const [isVSCode, setIsVSCode] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected')
  const [useMockData, setUseMockData] = useState(
    process.env.NEXT_PUBLIC_DEMO !== '0'
  )
  const [disable1MContext, setDisable1MContext] = useState(false)
  const pendingEventsRef = useRef<SimulationEvent[]>([])
  const [, setEventVersion] = useState(0) // trigger re-render on new events

  // Session state
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const selectedSessionIdRef = useRef<string | null>(null)
  const sessionEventsRef = useRef<Map<string, SimulationEvent[]>>(new Map())
  /** True while a session switch is pending (between auto-select and useLayoutEffect).
   *  Prevents the animation frame from processing events in the wrong simulation context. */
  const sessionSwitchPendingRef = useRef(false)
  const [sessionsWithActivity, setSessionsWithActivity] = useState<Set<string>>(new Set())

  /** Past work per session; kept apart from the events so it never spawns anything */
  const jobsRef = useRef<Map<string, Map<string, AgentJob>>>(new Map())
  /** Last answer of getJobs by session, reused until something new comes in */
  const jobListRef = useRef<Map<string, { key: string; jobs: AgentJob[] }>>(new Map())
  const jobsVersionRef = useRef(0)

  /** Shown sessions by id; a ref because events arrive between renders */
  const knownSessionsRef = useRef<Map<string, SessionInfo>>(new Map())
  const mergeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sharedBaseRef = useRef(0)
  const [sharedViewVersion, setSharedViewVersion] = useState(0)
  /** Sessions the relay knows but the user closed here */
  const dismissedSessionsRef = useRef<Map<string, SessionInfo>>(new Map())
  const [closedCount, setClosedCount] = useState(0)
  /** Waiting sessions kept off the screen by the switch */
  const hiddenWaitingRef = useRef<Map<string, SessionInfo>>(new Map())
  const [hiddenWaitingCount, setHiddenWaitingCount] = useState(0)
  const [showWaiting, setShowWaitingState] = useState(loadShowWaiting)
  const showWaitingRef = useRef(showWaiting)
  const closedRef = useRef<Closed | null>(null)
  const closed = useCallback(() => closedRef.current ??= loadClosed(), [])

  /** Merge every shown session into pending, replacing what is there */
  const flushShared = useCallback(() => {
    if (mergeTimerRef.current) clearTimeout(mergeTimerRef.current)
    mergeTimerRef.current = setTimeout(() => {
      mergeTimerRef.current = null
      if (selectedSessionIdRef.current !== ALL_SESSIONS) return
      const shown = [...knownSessionsRef.current.values()]
      sharedBaseRef.current = shown.length ? Math.min(...shown.map(s => s.startTime)) : Date.now()
      sessionSwitchPendingRef.current = false
      pendingEventsRef.current.length = 0
      const histories = new Map(shown.map(s => [s.id, withClosedAgents(sessionEventsRef.current.get(s.id) ?? [], s, closed())]))
      for (const e of mergeSessions(shown, histories, sharedBaseRef.current)) pendingEventsRef.current.push(e)
      // Labelled as of now: this brings the clock past the history, or its cards
      // and messages would look new until the next live event
      const now = (Date.now() - sharedBaseRef.current) / 1000
      pendingEventsRef.current.push(...shown.map(s => labelEvent(s, now)))
      setEventVersion(v => v + 1)
    }, MERGE_DELAY_MS)
  }, [closed])

  // Connect to standalone dev relay server via SSE when not in VS Code
  useEffect(() => {
    if (typeof window === 'undefined') return
    const bridge = vscodeBridge
    if (!bridge) return

    // Skip in VS Code — extension handles events via postMessage
    if (bridge.isVSCode) return

    // Connect to relay in dev mode or standalone CLI mode
    const isStandalone = process.env.AGENT_FLOW_STANDALONE === '1'
    if (!isStandalone && (process.env.NODE_ENV !== 'development' || process.env.NEXT_PUBLIC_DEMO !== '0')) return

    const relayPort = process.env.NEXT_PUBLIC_RELAY_PORT || ''
    const es = new EventSource(relayPort ? `http://127.0.0.1:${relayPort}/events` : '/events')

    es.onopen = () => {
      setConnectionStatus('connected')
      setUseMockData(false)
    }
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        window.postMessage(data, '*')
      } catch {}
    }
    es.onerror = () => {
      setConnectionStatus('disconnected')
    }

    return () => {
      es.close()
    }
  }, [])

  useEffect(() => {
    const bridge = vscodeBridge
    if (!bridge) { return }

    // Listen for bridge initialization (event-driven, no polling)
    const unsubInit = bridge.onInit(() => {
      setIsVSCode(true)
      setUseMockData(false)
    })

    // Listen for events — buffer by session, deliver to pending if session matches.
    // selectedSessionIdRef is updated synchronously (not via React state) so it's
    // always current even before React re-renders.
    const unsubEvent = bridge.onEvent((event: AgentEvent) => {
      const simEvent: SimulationEvent = {
        time: event.time,
        type: event.type as SimulationEvent['type'],
        payload: event.payload,
        sessionId: event.sessionId,
      }

      if (event.type === 'agent_history') {
        if (!event.sessionId) return
        const jobs = jobsRef.current.get(event.sessionId) ?? new Map<string, AgentJob>()
        mergeJobs(jobs, event.payload.jobs)
        jobsRef.current.set(event.sessionId, jobs)
        jobsVersionRef.current++
        setEventVersion(v => v + 1)
        return
      }

      // Always buffer by session (for replay on session switch)
      if (event.sessionId) {
        const buf = sessionEventsRef.current.get(event.sessionId) || []
        buf.push(simEvent)
        sessionEventsRef.current.set(event.sessionId, buf)
        // Keep lastActivityTime roughly current (throttled: one state update per 5s per session)
        const now = Date.now()
        setSessions(prev => {
          const s = prev.find(x => x.id === event.sessionId)
          if (!s || now - s.lastActivityTime < 5000) return prev
          return prev.map(x => x.id === event.sessionId ? { ...x, lastActivityTime: now } : x)
        })
      }

      // Deliver to pending if session matches (ref is always current).
      // Skip if a session switch is pending — useLayoutEffect will flush
      // from the session buffer once the simulation state is swapped.
      const selected = selectedSessionIdRef.current
      if (selected && event.sessionId === selected && !sessionSwitchPendingRef.current) {
        pendingEventsRef.current.push(simEvent)
        setEventVersion(v => v + 1)
      } else if (selected === ALL_SESSIONS) {
        const session = event.sessionId && knownSessionsRef.current.get(event.sessionId)
        if (session && !sessionSwitchPendingRef.current) {
          pendingEventsRef.current.push(toSharedEvent(simEvent, session, sharedBaseRef.current))
          setEventVersion(v => v + 1)
        }
      } else if (event.sessionId && event.sessionId !== selected) {
        // Track background activity for unselected sessions
        setSessionsWithActivity(prev => {
          if (prev.has(event.sessionId!)) return prev
          const next = new Set(prev)
          next.add(event.sessionId!)
          return next
        })
      }

      // Re-add dismissed sessions when new events arrive
      const saved = event.sessionId && dismissedSessionsRef.current.get(event.sessionId)
      if (saved && !eventStaysClosed(closed(), saved, event)) {
        dismissedSessionsRef.current.delete(saved.id)
        delete closed().sessions[saved.id]
        saveClosed(closed())
        setClosedCount(dismissedSessionsRef.current.size)
        knownSessionsRef.current.set(saved.id, saved)
        if (selectedSessionIdRef.current === ALL_SESSIONS) sessionSwitchPendingRef.current = true
        setSharedViewVersion(v => v + 1)
        setSessions(prev => prev.find(s => s.id === saved.id) ? prev
          : [...prev, { ...saved, status: 'active' as const, lastActivityTime: Date.now() }])
      }
    })

    const unsubStatus = bridge.onStatus((status) => {
      setConnectionStatus(status)
    })

    const unsubConfig = bridge.onConfig((config) => {
      if (config.showMockData !== undefined) { setUseMockData(config.showMockData) }
      if (config.disable1MContext !== undefined) { setDisable1MContext(config.disable1MContext) }
    })

    // Session lifecycle tracking
    // Note: these handlers only update session list + selection state.
    // Event flushing is handled by the consumer (index.tsx effect) to avoid
    // races between auto-flush here and save/restore logic there.
    const unsubSession = bridge.onSession((type, data) => {
      if (type === 'reset') {
        // Panel was reopened — clear all stale state
        setSessions([])
        setSelectedSessionId(null)
        selectedSessionIdRef.current = null
        pendingEventsRef.current.length = 0
        sessionEventsRef.current.clear()
        jobsRef.current.clear()
        knownSessionsRef.current.clear()
        setSessionsWithActivity(new Set())
        dismissedSessionsRef.current.clear()
        setClosedCount(0)
        hiddenWaitingRef.current.clear()
        setHiddenWaitingCount(0)
        setEventVersion(v => v + 1)
        return
      }
      if (type === 'list') {
        const all = data as SessionInfo[]
        const kept = all.filter(s => !staysClosed(closed(), s.id, s.lastActivityTime))
        dismissedSessionsRef.current = new Map(all.filter(s => !kept.includes(s)).map(s => [s.id, s]))
        setClosedCount(dismissedSessionsRef.current.size)
        const sessionList = kept.filter(s => !hiddenAsWaiting(s, showWaitingRef.current))
        hiddenWaitingRef.current = new Map(kept.filter(s => !sessionList.includes(s)).map(s => [s.id, s]))
        setHiddenWaitingCount(hiddenWaitingRef.current.size)
        setSessions(sessionList)
        knownSessionsRef.current = new Map(sessionList.map(s => [s.id, s]))
        // Auto-select: prefer active sessions, then most recently active.
        // Only set selection — useLayoutEffect handles flushing events.
        if (!selectedSessionIdRef.current && sessionList.length > 0) {
          const sorted = [...sessionList].sort((a, b) => {
            const aActive = a.status === 'active' ? 1 : 0
            const bActive = b.status === 'active' ? 1 : 0
            if (aActive !== bActive) return bActive - aActive
            return b.lastActivityTime - a.lastActivityTime
          })
          const autoId = sorted.length > 1 ? ALL_SESSIONS : sorted[0].id
          sessionSwitchPendingRef.current = true
          pendingEventsRef.current.length = 0
          selectedSessionIdRef.current = autoId
          setSelectedSessionId(autoId)
        }
      } else if (type === 'started') {
        const session = data as SessionInfo
        if (staysClosed(closed(), session.id, session.lastActivityTime)) {
          dismissedSessionsRef.current.set(session.id, session)
          setClosedCount(dismissedSessionsRef.current.size)
          return
        }
        if (dismissedSessionsRef.current.delete(session.id)) setClosedCount(dismissedSessionsRef.current.size)
        if (hiddenAsWaiting(session, showWaitingRef.current)) {
          hiddenWaitingRef.current.set(session.id, session)
          setHiddenWaitingCount(hiddenWaitingRef.current.size)
          return
        }
        const cameOut = hiddenWaitingRef.current.delete(session.id)
        if (cameOut) setHiddenWaitingCount(hiddenWaitingRef.current.size)
        const known = knownSessionsRef.current.get(session.id)
        const wokeUp = !!known?.waiting && !session.waiting
        // Resume after inactivity re-sends 'started' for a session we may already
        // be showing. Re-arming the switch for the same id would set
        // sessionSwitchPendingRef without anything ever clearing it (the layout
        // effect only runs when the selection changes), freezing event delivery.
        const selected = selectedSessionIdRef.current
        const alreadySelected = session.id === selected || selected === ALL_SESSIONS
        knownSessionsRef.current.set(session.id, known ? { ...known, waiting: session.waiting } : session)
        setSessions(prev => {
          const existing = prev.find(s => s.id === session.id)
          if (existing) {
            // Session resumed after inactivity — mark active again
            return prev.map(s => s.id === session.id
              ? { ...s, status: 'active' as const, lastActivityTime: Date.now(), waiting: session.waiting }
              : s)
          }
          return [...prev, session]
        })
        if (cameOut && selected === ALL_SESSIONS) {
          // Its past is buffered but was never drawn
          sessionSwitchPendingRef.current = true
          setSharedViewVersion(v => v + 1)
        }
        if (alreadySelected || wokeUp) return
        // Auto-select newly started session.
        // Set switch-pending flag to prevent the animation frame from processing
        // events in the wrong simulation state before useLayoutEffect swaps it.
        sessionSwitchPendingRef.current = true
        pendingEventsRef.current.length = 0
        // A second session opens the shared view instead of hiding the first one
        const nextId = knownSessionsRef.current.size > 1 ? ALL_SESSIONS : session.id
        selectedSessionIdRef.current = nextId
        setSelectedSessionId(nextId)
      } else if (type === 'updated') {
        const { sessionId, label } = data as { sessionId: string; label: string }
        setSessions(prev => prev.map(s =>
          s.id === sessionId ? { ...s, label } : s
        ))
        const hidden = hiddenWaitingRef.current.get(sessionId)
        if (hidden) hiddenWaitingRef.current.set(sessionId, { ...hidden, label })
        const known = knownSessionsRef.current.get(sessionId)
        if (known) {
          const renamed = { ...known, label }
          knownSessionsRef.current.set(sessionId, renamed)
          if (selectedSessionIdRef.current === ALL_SESSIONS && !sessionSwitchPendingRef.current) {
            pendingEventsRef.current.push(labelEvent(renamed))
            setEventVersion(v => v + 1)
          }
        }
      } else if (type === 'ended') {
        const sessionId = data as string
        if (hiddenWaitingRef.current.delete(sessionId)) setHiddenWaitingCount(hiddenWaitingRef.current.size)
        setSessions(prev => prev.map(s =>
          s.id === sessionId ? { ...s, status: 'completed' as const } : s
        ))
      }
    })

    return () => {
      unsubInit()
      unsubEvent()
      unsubStatus()
      unsubConfig()
      unsubSession()
    }
  }, [])

  const consumeEvents = useCallback(() => {
    // Clear in-place so stale closures in animation callbacks
    // also see the cleared array (prevents multi-frame reprocessing)
    pendingEventsRef.current.length = 0
  }, [])

  /** Switch session selection. Does NOT flush events — call flushSessionEvents
   *  from useLayoutEffect after the simulation state has been saved/swapped. */
  const selectSession = useCallback((sessionId: string | null) => {
    // Block event delivery to pending until the simulation state is swapped
    sessionSwitchPendingRef.current = true
    pendingEventsRef.current.length = 0
    selectedSessionIdRef.current = sessionId
    setSelectedSessionId(sessionId)
    if (sessionId === ALL_SESSIONS) {
      setSessionsWithActivity(new Set())
    } else if (sessionId) {
      setSessionsWithActivity(prev => {
        if (!prev.has(sessionId)) return prev
        const next = new Set(prev)
        next.delete(sessionId)
        return next
      })
    }
  }, [])

  /** Flush buffered events for the selected session into pending.
   *  Must be called from useLayoutEffect AFTER simulation state is saved/swapped. */
  const flushSessionEvents = useCallback((sessionId: string, fromIndex = 0) => {
    if (sessionId === ALL_SESSIONS) {
      flushShared()
      return
    }
    sessionSwitchPendingRef.current = false
    const session = knownSessionsRef.current.get(sessionId)
    const events = sessionEventsRef.current.get(sessionId) || []
    const buffered = session && fromIndex === 0 ? withClosedAgents(events, session, closed()) : events
    pendingEventsRef.current.length = 0
    pendingEventsRef.current.push(...buffered.slice(fromIndex))
    setEventVersion(v => v + 1)
  }, [flushShared, closed])

  const getSessionEventCount = useCallback((sessionId: string): number => {
    return sessionEventsRef.current.get(sessionId)?.length ?? 0
  }, [])

  const removeSession = useCallback((sessionId: string, live = false) => {
    const session = knownSessionsRef.current.get(sessionId)
    if (session) dismissedSessionsRef.current.set(sessionId, session)
    closed().sessions[sessionId] = { at: Date.now(), live }
    saveClosed(closed())
    setClosedCount(dismissedSessionsRef.current.size)
    knownSessionsRef.current.delete(sessionId)
    if (selectedSessionIdRef.current === ALL_SESSIONS) sessionSwitchPendingRef.current = true
    setSharedViewVersion(v => v + 1)
    setSessions(prev => prev.filter(s => s.id !== sessionId))
    setSessionsWithActivity(prev => {
      if (!prev.has(sessionId)) return prev
      const next = new Set(prev)
      next.delete(sessionId)
      return next
    })
  }, [closed])

  const showClosed = useCallback(() => {
    const back = [...dismissedSessionsRef.current.values()]
    dismissedSessionsRef.current.clear()
    for (const s of back) {
      knownSessionsRef.current.set(s.id, s)
      delete closed().sessions[s.id]
    }
    saveClosed(closed())
    setClosedCount(0)
    setSessions(prev => [...prev, ...back.filter(s => !prev.some(p => p.id === s.id))])
    if (selectedSessionIdRef.current === ALL_SESSIONS) sessionSwitchPendingRef.current = true
    setSharedViewVersion(v => v + 1)
  }, [closed])

  const setShowWaiting = useCallback((show: boolean) => {
    showWaitingRef.current = show
    saveShowWaiting(show)
    setShowWaitingState(show)
    const from = show ? hiddenWaitingRef.current : knownSessionsRef.current
    const to = show ? knownSessionsRef.current : hiddenWaitingRef.current
    const moved = [...from.values()].filter(s => s.waiting)
    for (const s of moved) {
      from.delete(s.id)
      to.set(s.id, s)
    }
    setHiddenWaitingCount(hiddenWaitingRef.current.size)
    if (!moved.length) return
    const ids = new Set(moved.map(s => s.id))
    setSessions(prev => [...prev.filter(s => !ids.has(s.id)), ...(show ? moved : [])])
    const selected = selectedSessionIdRef.current
    if (!selected || (!show && ids.has(selected))) selectSession(ALL_SESSIONS)
    else if (selected === ALL_SESSIONS) sessionSwitchPendingRef.current = true
    setSharedViewVersion(v => v + 1)
  }, [selectSession])

  /** Take dead agents off the screen. Recorded in the session's history as an event,
   *  so tab switches and rebuilds replay it, and later work brings the agent back. */
  const dismissAgents = useCallback((ids: string[]) => {
    const selected = selectedSessionIdRef.current
    for (const id of ids) {
      const sessionId = sessionOf(id) ?? selected
      if (!sessionId) continue
      const buf = sessionEventsRef.current.get(sessionId) || []
      const event: SimulationEvent = {
        time: buf.reduce((t, e) => Math.max(t, e.time), 0),
        type: 'agent_dismiss', payload: { name: unscoped(id) }, sessionId,
      }
      buf.push(event)
      sessionEventsRef.current.set(sessionId, buf)
      ;(closed().agents[sessionId] ??= {})[unscoped(id)] = Date.now()
      if (sessionSwitchPendingRef.current) continue
      const session = knownSessionsRef.current.get(sessionId)
      if (selected === sessionId) pendingEventsRef.current.push(event)
      else if (selected === ALL_SESSIONS && session) pendingEventsRef.current.push(toSharedEvent(event, session, sharedBaseRef.current))
    }
    saveClosed(closed())
    setEventVersion(v => v + 1)
  }, [closed])

  const getJobs = useCallback((sessionId: string): AgentJob[] => {
    const events = sessionEventsRef.current.get(sessionId) ?? []
    const told = [...jobsRef.current.get(sessionId)?.values() ?? []]
    const requests = told.some(j => j.kind === 'request')
    const subAgents = told.some(j => j.kind !== 'request')
    const key = `${jobsVersionRef.current}:${requests && subAgents ? '' : events.length}`
    const cached = jobListRef.current.get(sessionId)
    if (cached?.key === key) return cached.jobs
    const startTime = knownSessionsRef.current.get(sessionId)?.startTime ?? Date.now()
    const jobs = [
      ...told,
      ...(requests ? [] : requestsFromEvents(events, startTime)),
      ...(subAgents ? [] : jobsFromEvents(events, startTime)),
    ]
    jobListRef.current.set(sessionId, { key, jobs })
    return jobs
  }, [])

  const bridgeOpenFile = useCallback((filePath: string, line?: number) => {
    vscodeBridge?.openFile(filePath, line)
  }, [])

  return {
    isVSCode,
    connectionStatus,
    pendingEvents: pendingEventsRef.current,
    consumeEvents,
    useMockData,
    disable1MContext,
    bridgeOpenFile,
    sessions,
    selectedSessionId,
    selectedSessionIdRef,
    selectSession,
    flushSessionEvents,
    getSessionEventCount,
    sessionsWithActivity,
    sharedViewVersion,
    removeSession,
    closedCount,
    showClosed,
    showWaiting,
    waitingCount: hiddenWaitingCount + sessions.filter(s => s.waiting && s.status === 'active').length,
    setShowWaiting,
    dismissAgents,
    getJobs,
  }
}
