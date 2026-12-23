"use client"

import { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from "react"
import { useAgentSimulation } from "@/hooks/use-agent-simulation"
import { useVSCodeBridge } from "@/hooks/use-vscode-bridge"
import { useSelectionState } from "@/hooks/use-selection-state"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import { AgentCanvas } from "./canvas"
import { ControlBar } from "./control-bar"
import { AgentDetailCard } from "./agent-detail-card"
import { GlassContextMenu } from "./glass-context-menu"
import { ToolDetailPopup } from "./tool-detail-popup"
import { DiscoveryDetailPopup } from "./discovery-detail-popup"
import { FileAttentionPanel } from "./file-attention-panel"
import { TimelinePanel } from "./timeline-panel"
import { TOP_BAR, BOTTOM_BAR } from "@/hooks/use-panel-width"
import { AgentChatPanel } from "./chat-panel"
import { SessionTranscriptPanel } from "./session-transcript-panel"
import { OpenFileProvider } from "./tool-content-renderer"
import { stopPropagationHandlers } from "./shared-ui"
import { TimelineEvent, TIMING, Z } from "@/lib/agent-types"
import { COLORS } from "@/lib/colors"
import { ALL_SESSIONS, sessionOf } from "@/lib/all-sessions"
import { deadSessions, ghostIds, sessionKey } from "@/lib/finished-agents"
import { groupTeams } from "@/lib/teams"
import { loadTitles, renameSession, titleResolver, titleAgents, titleTimeline } from "@/lib/session-titles"
import { onlySession } from "@/lib/focus-view"
import { menuActions } from "@/lib/context-actions"
import { scopedId } from "@/lib/all-sessions"
import { canGoTo, goTo } from "@/lib/desktop"
import { agentPath } from "@/lib/agent-address"
import { TitleInput } from "./title-input"
import { useOwnAgents } from "@/hooks/use-own-agents"
import { useAgentAddress } from "@/hooks/use-agent-address"
import { api, dropOutcome, forSubAgent, ownAgentAt, taskJob, type Job, type OwnAgent, type Task } from "@/lib/own-agents"
import { TaskPanel } from "./task-panel"
import { NewAgentDialog } from "./new-agent-dialog"
import { AgentTerminal } from "./agent-terminal"
import { AgentComposer } from "./agent-composer"
import { usePanelWidth } from "@/hooks/use-panel-width"
import { formatTokens } from "@/lib/utils"

import { MOCK_DURATION } from "@/lib/mock-scenario"
import { MessageFeedPanel } from "./message-feed-panel"
import { TopBar } from "./top-bar"
import { useAudioEffects } from "@/hooks/use-audio-effects"

export function AgentVisualizer() {
  const bridge = useVSCodeBridge()

  const {
    frameRef,
    agents,
    toolCalls,
    particles,
    edges,
    discoveries,
    fileAttention,
    timelineEntries,
    currentTime,
    isPlaying,
    speed,
    maxTimeReached,
    conversations,
    play,
    pause,
    restart,
    setSpeed,
    seekToTime,
    updateAgentPosition,
    saveSnapshot,
    restoreSnapshot,
  } = useAgentSimulation({
    useMockData: bridge.useMockData,
    externalEvents: bridge.pendingEvents,
    onExternalEventsConsumed: bridge.consumeEvents,
    sessionFilter: bridge.selectedSessionId,
    // Pass the ref that's updated synchronously in session-started handler,
    // so the animation frame never uses a stale filter value.
    sessionFilterRef: bridge.selectedSessionIdRef,
    disable1MContext: bridge.disable1MContext,
  })

  // ─── What is shown: session names, and the one session in focus ───────────
  const [titles, setTitles] = useState<Map<string, string>>(() => new Map())
  useEffect(() => setTitles(loadTitles()), [])
  const titleOf = useMemo(
    () => titleResolver(bridge.sessions, titles, bridge.selectedSessionId),
    [bridge.sessions, titles, bridge.selectedSessionId],
  )
  const titledSessions = useMemo(
    () => bridge.sessions.map(s => ({ ...s, label: titles.get(s.id) ?? s.label })),
    [bridge.sessions, titles],
  )
  const rename = useCallback((sessionId: string, name: string) => {
    const automatic = bridge.sessions.find(s => s.id === sessionId)?.label
    setTitles(prev => renameSession(prev, sessionId, name, automatic))
  }, [bridge.sessions])

  const [notice, setNotice] = useState('')
  const onMissing = useCallback(() => setNotice('Bu adresteki ajan şu an ekranda yok'), [])
  const { focus, focused, setFocus } = useAgentAddress(titledSessions, bridge.selectedSessionId, onMissing)

  const shownAgents = useMemo(() => titleAgents(onlySession(agents, focused), titleOf), [agents, focused, titleOf])
  const shownConversations = useMemo(() => onlySession(conversations, focused), [conversations, focused])
  const shownTimeline = useMemo(
    () => titleTimeline(onlySession(timelineEntries, focused), shownAgents),
    [timelineEntries, focused, shownAgents],
  )

  const selection = useSelectionState({ agents: shownAgents, toolCalls, discoveries })
  /** Orchestrator being renamed from the canvas menu, and where */
  const [renaming, setRenaming] = useState<{ agentId: string; x: number; y: number } | null>(null)

  const [showStats, setShowStats] = useState(false)
  const [showHexGrid, setShowHexGrid] = useState(true)
  const [showCostOverlay, setShowCostOverlay] = useState(false)
  const [showTimeline, setShowTimeline] = useState(false)
  const panelSize = usePanelWidth(!!focus)
  /** Only the agents on screen, every panel out of the way */
  const [alone, setAlone] = useState(false)
  const toggleAlone = useCallback(() => setAlone(a => !a), [])
  const focusOnRef = useRef<((agentId: string) => void) | null>(null)
  const [showFileAttention, setShowFileAttention] = useState(false)
  const [showTranscript, setShowTranscript] = useState(false)

  // Mutually exclusive panel toggling — opening one closes the others
  const toggleExclusivePanel = useCallback((panel: 'files' | 'transcript' | 'cost') => {
    setShowFileAttention(prev => panel === 'files' ? !prev : false)
    setShowTranscript(prev => panel === 'transcript' ? !prev : false)
    setShowCostOverlay(prev => panel === 'cost' ? !prev : false)
  }, [])
  const [zoomToFitTrigger, setZoomToFitTrigger] = useState(0)

  const [isReviewing, setIsReviewing] = useState(false)
  const { isMuted, seekingRef, handleToggleMute } = useAudioEffects(agents, toolCalls, isReviewing)

  // Auto-play on mount
  useEffect(() => {
    const timer = setTimeout(() => play(), TIMING.autoPlayDelayMs)
    return () => clearTimeout(timer)
  }, [play])

  // Timeline events — incremental: only processes new conversation messages
  const timelineCacheRef = useRef<{
    counts: Map<string, number>
    events: TimelineEvent[]
    idCounter: number
  }>({ counts: new Map(), events: [], idCounter: 0 })

  // Per-session state cache: save/restore simulation state on tab switch
  // so sessions stay up to date and switching is instant.
  // useLayoutEffect ensures restart happens synchronously before any animation
  // frame can consume and discard events from pendingEventsRef.
  const sessionCacheRef = useRef<Map<string, { snapshot: ReturnType<typeof saveSnapshot>; eventCount: number }>>(new Map())
  const prevSelectedRef = useRef<string | null>(null)
  const sharedVersionRef = useRef(0)
  useLayoutEffect(() => {
    const sharedChanged = sharedVersionRef.current !== bridge.sharedViewVersion
    sharedVersionRef.current = bridge.sharedViewVersion
    if (bridge.selectedSessionId === null && prevSelectedRef.current !== null) {
      // Bridge reset (panel reopened / relay restarted): cached snapshots are stale
      sessionCacheRef.current.clear()
      prevSelectedRef.current = null
      return
    }
    if (bridge.selectedSessionId && (bridge.selectedSessionId !== prevSelectedRef.current
      || (sharedChanged && bridge.selectedSessionId === ALL_SESSIONS))) {
      // Review/scrub state is per-component, not per-session: the incoming tab is restored live
      timelineCacheRef.current = { counts: new Map(), events: [], idCounter: 0 }
      setIsReviewing(false)
      // Save outgoing session state (if any)
      // The shared view is always rebuilt from the sessions' own histories
      if (prevSelectedRef.current !== null && prevSelectedRef.current !== ALL_SESSIONS) {
        sessionCacheRef.current.set(prevSelectedRef.current, {
          snapshot: saveSnapshot(),
          eventCount: bridge.getSessionEventCount(prevSelectedRef.current),
        })
      }

      // Restore or cold-start the incoming session, then flush events.
      // Flushing happens HERE (after state swap) to prevent the animation
      // frame from processing events in the wrong simulation context.
      const cached = sessionCacheRef.current.get(bridge.selectedSessionId)
      if (cached) {
        restoreSnapshot(cached.snapshot)
        bridge.flushSessionEvents(bridge.selectedSessionId, cached.eventCount)
      } else {
        restart()
        bridge.flushSessionEvents(bridge.selectedSessionId)
      }

      prevSelectedRef.current = bridge.selectedSessionId
    }
  }, [bridge.selectedSessionId, restart, bridge.flushSessionEvents, saveSnapshot, restoreSnapshot, bridge.getSessionEventCount, bridge.sharedViewVersion])

  const timelineEvents = useMemo((): TimelineEvent[] => {
    const cache = timelineCacheRef.current
    let appended = false
    for (const [agentId, msgs] of conversations) {
      const prevLen = cache.counts.get(agentId) ?? 0
      if (msgs.length > prevLen) {
        for (let i = prevLen; i < msgs.length; i++) {
          const msg = msgs[i]
          cache.events.push({
            id: `event-${cache.idCounter++}`,
            type: msg.type === 'tool_call' ? 'tool_call' : msg.type === 'tool_result' ? 'tool_result' : 'message',
            label: msg.content.slice(0, 20),
            timestamp: msg.timestamp,
            nodeId: agentId,
          })
        }
        cache.counts.set(agentId, msgs.length)
        appended = true
      }
    }
    if (appended) cache.events.sort((a, b) => a.timestamp - b.timestamp)
    return cache.events
  }, [conversations])

  // Review mode: when in live mode and user pauses to scrub through history

  const handlePlayPause = useCallback(() => {
    if (isPlaying) {
      pause()
      setIsReviewing(true)
    } else {
      play()
    }
  }, [isPlaying, play, pause])

  const handleEnterReview = useCallback(() => {
    pause()
    setIsReviewing(true)
  }, [pause])

  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleResumeLive = useCallback(() => {
    setIsReviewing(false)
    seekToTime(maxTimeReached)
    setZoomToFitTrigger(n => n + 1)
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current)
    resumeTimerRef.current = setTimeout(() => { resumeTimerRef.current = null; play() }, TIMING.resumeLiveDelayMs)
  }, [seekToTime, maxTimeReached, play])
  useEffect(() => () => { if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current) }, [])

  const handleRestart = useCallback(() => {
    setIsReviewing(false)
    restart(true)
  }, [restart])

  const exitFocus = useCallback(() => {
    if (!focus) return
    setFocus(null)
    selection.clearAllSelections()
    setZoomToFitTrigger(n => n + 1)
  }, [focus, setFocus, selection.clearAllSelections])

  /** A click on the canvas: an orchestrator takes the focus, empty space gives it up */
  const handleCanvasClick = useCallback((id: string | null) => {
    if (id === null) exitFocus()
    else if (bridge.selectedSessionId === ALL_SESSIONS && shownAgents.get(id)?.isMain) setFocus(sessionOf(id))
    selection.handleAgentClick(id)
  }, [exitFocus, setFocus, bridge.selectedSessionId, shownAgents, selection.handleAgentClick])

  // ─── Agents started here, and the tasks given to them ─────────────────────
  const own = useOwnAgents()
  const [showTasks, setShowTasks] = useState(false)
  const [newAgent, setNewAgent] = useState<{ job?: Job; project?: string } | null>(null)
  /** Own agent shown in the side panel before it has a node to select */
  const [openOwn, setOpenOwn] = useState<string | null>(null)
  const [giveMenu, setGiveMenu] = useState<{ at: { x: number; y: number }; items: React.ComponentProps<typeof GlassContextMenu>["items"] } | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 5000)
    return () => clearTimeout(timer)
  }, [notice])
  const agentAtRef = useRef<((x: number, y: number) => string | null) | null>(null)

  const give = async (agent: OwnAgent, job: Job, way: 'job' | 'subagent') => {
    try {
      if (way === 'subagent') {
        await api('POST', `agents/${agent.id}/send`, forSubAgent(job))
        setNotice(`${agent.title}: alt ajana vermesi söylendi`)
      } else {
        const { result } = await (await api('POST', `agents/${agent.id}/jobs`, job)).json()
        setNotice(result === 'started' ? `${agent.title} işe başladı` : `${agent.title}: sıraya alındı`)
      }
      void own.refresh()
    } catch (e) { setNotice((e as Error).message) }
  }

  const giveOrAsk = (agent: OwnAgent, task: Task, at: { x: number; y: number }) => {
    const job = taskJob(task)
    if (dropOutcome(agent.id, agent) === 'start') { void give(agent, job, 'job'); return }
    setGiveMenu({ at, items: [
      { label: 'Sıraya al', onClick: () => void give(agent, job, 'job') },
      // Only an agent at work can pass it on; one still opening cannot take a message yet
      ...(agent.activity === 'busy' ? [{ label: 'Alt ajan açıp ona ver', onClick: () => void give(agent, job, 'subagent') }] : []),
    ] })
  }

  /** The node under a point, unless a panel lies over it */
  const nodeAt = (at: { x: number; y: number }) => {
    const top = document.elementsFromPoint(at.x, at.y).find(e => !e.closest('[aria-hidden]'))
    return top instanceof HTMLCanvasElement ? { id: agentAtRef.current?.(at.x, at.y) ?? null } : null
  }

  const handleTaskOver = (at: { x: number; y: number } | null) => {
    const node = at && nodeAt(at)
    selection.setHoveredAgentId(node?.id ?? null)
    return node ? dropOutcome(node.id, node.id ? ownAgentAt(own.agents, node.id, bridge.selectedSessionId) : undefined) : null
  }

  const handleTaskDrop = (task: Task, at: { x: number; y: number }) => {
    const node = nodeAt(at)
    if (!node) return
    if (!node.id) { setNewAgent({ job: taskJob(task), project: task.project }); return }
    const agent = ownAgentAt(own.agents, node.id, bridge.selectedSessionId)
    if (agent) giveOrAsk(agent, task, at)
    else setGiveMenu({ at, items: [{ label: 'Dışarıda açılmış. Bu iş için yeni ajan aç', onClick: () => setNewAgent({ job: taskJob(task), project: task.project }) }] })
  }

  const handleTaskGive = (task: Task, at: { x: number; y: number }) => setGiveMenu({ at, items: [
    ...own.agents.filter(a => a.activity !== 'exited').map(a => ({ label: a.title, onClick: () => setTimeout(() => giveOrAsk(a, task, at)) })),
    { label: '＋ Yeni ajan aç', onClick: () => setNewAgent({ job: taskJob(task), project: task.project }) },
  ] })

  // Keyboard shortcuts
  const keyboardActions = useMemo(() => ({
    togglePlayPause: handlePlayPause,
    toggleFilePanel: () => toggleExclusivePanel('files'),
    toggleTranscript: () => toggleExclusivePanel('transcript'),
    toggleTimeline: () => { setShowTimeline(prev => !prev) },
    toggleHexGrid: () => { setShowHexGrid(prev => !prev) },
    toggleStats: () => { setShowStats(prev => !prev) },
    toggleCostOverlay: () => toggleExclusivePanel('cost'),
    zoomToFit: () => { setZoomToFitTrigger(n => n + 1) },
    toggleAlone,
    clearSelection: () => {
      if (alone) { setAlone(false); return }
      selection.clearAllSelections()
      exitFocus()
    },
    deselectAgent: () => { selection.clearAgent() },
    closeTranscript: () => { setShowTranscript(false) },
    toggleMute: handleToggleMute,
    setSpeed,
    selectedAgentId: selection.selectedAgentId,
  }), [handlePlayPause, selection.clearAllSelections, selection.clearAgent, selection.selectedAgentId, setSpeed, handleToggleMute, toggleExclusivePanel, exitFocus, alone, toggleAlone])

  useKeyboardShortcuts(keyboardActions)

  const totalTokens = useMemo(() => {
    let sum = 0
    for (const a of agents.values()) sum += a.tokensUsed
    return sum
  }, [agents])

  const selectedAgent = selection.selectedAgentId ? shownAgents.get(selection.selectedAgentId) : null
  const selectedConversation = selection.selectedAgentId ? (conversations.get(selection.selectedAgentId) || []) : []

  // Session runtime — drives the assistant label (CLAUDE vs CODEX) in transcript panels
  const sessionRuntime = useMemo(() => {
    for (const a of agents.values()) {
      if (a.runtime === 'codex') return 'codex' as const
    }
    return 'claude' as const
  }, [agents])

  // Session-wide conversation (all agents merged chronologically)
  // Only compute when the transcript panel is visible to avoid O(n log n) sort every frame
  const sessionConversation = useMemo(() => {
    if (!showTranscript) return []
    const all = Array.from(shownConversations.values()).flat()
    return all.sort((a, b) => a.timestamp - b.timestamp)
  }, [shownConversations, showTranscript])

  /** `live`: whether it keeps running after it leaves the screen */
  const handleCloseSession = useCallback((id: string, live = bridge.sessions.find(s => s.id === id)?.status === 'active') => {
    if (focus === id) setFocus(null)
    bridge.removeSession(id, live)
    sessionCacheRef.current.delete(id)
    if (bridge.selectedSessionId === id) {
      const remaining = bridge.sessions.filter(s => s.id !== id)
      if (remaining.length > 0) {
        bridge.selectSession(remaining[remaining.length - 1].id)
      } else {
        bridge.selectSession(ALL_SESSIONS)
      }
    }
  }, [bridge, focus, setFocus])

  // Clearing only changes the screen: it needs a live history to record itself in
  const canClear = !bridge.useMockData && !isReviewing
  const ghosts = useMemo(() => ghostIds(shownAgents), [shownAgents])

  /** Clear dead agents; a dead session goes the way its tab's ✕ does */
  const clearGhosts = useCallback((ids: string[]) => {
    const dead = deadSessions(agents)
    const shared = bridge.selectedSessionId === ALL_SESSIONS
    // A single view with nowhere else to go keeps its tab and empties instead
    const closing = new Set(ids.filter(id => agents.get(id)?.isMain && dead.has(sessionKey(id)))
      .map(id => sessionOf(id) ?? bridge.selectedSessionId ?? '')
      .filter(s => bridge.sessions.some(x => x.id === s) && (shared || bridge.sessions.length > 1)))
    for (const id of closing) handleCloseSession(id, false)
    bridge.dismissAgents(ids.filter(id => !closing.has(sessionOf(id) ?? bridge.selectedSessionId ?? '')))
    selection.clearAgent()
  }, [agents, bridge, handleCloseSession, selection.clearAgent])

  const selectedGhost = canClear && selectedAgent && ghosts.has(selectedAgent.id) ? selectedAgent : null
  const ghostTeam = selectedGhost
    ? groupTeams(shownAgents).find(t => t.members.some(m => m.id === selectedGhost.id) && t.members.every(m => ghosts.has(m.id)))
    : undefined

  /** Closing a running agent of our own ends its program, so it asks first */
  const askToEnd = (agent: OwnAgent, at: { x: number; y: number }) => setTimeout(() => setGiveMenu({ at, items: [
    { label: `Vazgeç, "${agent.title}" çalışsın`, onClick: () => {} },
    { label: 'Evet, ajanı kapat', danger: true, onClick: () => {
      api('DELETE', `agents/${agent.id}`).then(() => {
        selection.clearAgent()
        setOpenOwn(null)
        handleCloseSession(agent.id, false)
        void own.refresh()
      }, (e: Error) => setNotice(e.message))
    } },
  ] }))

  type MenuItems = React.ComponentProps<typeof GlassContextMenu>['items']
  const closeItems = (id: string, bubble?: boolean): MenuItems => {
    if (!canClear) return []
    const { close, closeTeam } = menuActions(shownAgents, id, bubble)
    const at = selection.contextMenu!
    const session = sessionOf(id) ?? bridge.selectedSessionId
    const live = ownAgentAt(own.agents, id, bridge.selectedSessionId)
    if (close) return [
      { label: '✕  Kapat', danger: true, onClick: () => clearGhosts(close) },
      ...(closeTeam ? [{ label: '✕  Ekibi kapat', danger: true, onClick: () => clearGhosts(closeTeam) }] : []),
    ]
    if (bubble || !shownAgents.get(id)?.isMain || !session) return [{ label: 'Kapat (işi bitince)', disabled: true, onClick: () => {} }]
    if (live) return [{ label: '✕  Kapat', danger: true, onClick: () => { askToEnd(live, at) } }]
    return [{ label: '✕  Kapat (ekrandan)', danger: true, onClick: () => {
      selection.clearAgent()
      handleCloseSession(session, true)
      setNotice('Ekrandan kaldırıldı, kendi penceresinde çalışmaya devam ediyor')
    } }]
  }

  // One menu everywhere; on an agent it also renames, and closes at the bottom
  const menuAt = selection.contextMenu
  const toRename = menuAt?.agentId && menuActions(shownAgents, menuAt.agentId, menuAt.bubble).rename
  const separator = { label: '', onClick: () => {}, separator: true }
  const closing = menuAt?.agentId ? closeItems(menuAt.agentId, menuAt.bubble) : []
  const menuSession = menuAt?.agentId ? sessionOf(menuAt.agentId) ?? bridge.selectedSessionId : null
  const focusHere = () => {
    if (!menuAt?.agentId || !menuSession) return
    setFocus(menuSession)
    // A sub-agent is shown with its team, and the camera goes to it
    if (!menuAt.bubble && !shownAgents.get(menuAt.agentId)?.isMain) {
      selection.handleAgentClick(menuAt.agentId)
      focusOnRef.current?.(menuAt.agentId)
    }
  }
  const contextMenuItems: MenuItems = menuAt ? [
    ...(menuSession && menuSession !== focus && !bridge.useMockData ? [{ label: '⌖  Odaklan', onClick: focusHere }] : []),
    ...(focused ? [{ label: '←  Hepsine dön', onClick: exitFocus }] : []),
    ...(toRename ? [{ label: '✎  Yeniden adlandır', onClick: () => setRenaming({ agentId: toRename, x: menuAt.x, y: menuAt.y }) }, separator] : []),
    { label: '◎  Hepsini sığdır', onClick: () => setZoomToFitTrigger(n => n + 1) },
    { label: '≡  İstatistikleri aç/kapat', onClick: () => setShowStats(prev => !prev) },
    { label: '⬡  Izgarayı aç/kapat', onClick: () => setShowHexGrid(prev => !prev) },
    ...(bridge.closedCount > 0 ? [{ label: `↩  Kapatılanları göster (${bridge.closedCount})`, onClick: bridge.showClosed }] : []),
    separator,
    { label: '⟲  Baştan başlat', onClick: restart },
    ...(closing.length ? [separator, ...closing] : []),
  ] : []

  const openFile = useCallback((filePath: string, line?: number) => {
    bridge.bridgeOpenFile(filePath, line)
  }, [bridge])

  // An agent's own page opens with all there is to know about it, once: closing the panel is up to the user
  const openedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!focus) { openedFor.current = null; return }
    if (openedFor.current === focus) return
    const mine = (id: string) => (sessionOf(id) ?? bridge.selectedSessionId) === focus
    const main = [...shownAgents.values()].find(a => a.isMain && mine(a.id))
    if (!main) return
    openedFor.current = focus
    if (!selection.selectedAgentId || !mine(selection.selectedAgentId)) selection.handleAgentClick(main.id)
  }, [focus, shownAgents, bridge.selectedSessionId, selection.selectedAgentId, selection.handleAgentClick])

  // The side panel's session: the selected agent's, or the only one there is
  const panelSession = selectedAgent
    ? sessionOf(selectedAgent.id) ?? (bridge.selectedSessionId !== ALL_SESSIONS ? bridge.selectedSessionId : null)
    : null
  const ownInPanel = selectedAgent
    ? own.agents.find(a => a.id === panelSession)
    : own.agents.find(a => a.id === openOwn)
  const panelOpen = (!!selectedAgent || !!ownInPanel) && !alone
  const tasksOpen = showTasks && !alone
  const cover = {
    left: tasksOpen && !panelSize.compact ? 352 : 0,
    right: panelOpen ? panelSize.covers.right : 0,
    top: alone ? 0 : TOP_BAR + 40,
    bottom: (alone ? 16 : BOTTOM_BAR) + (panelOpen ? panelSize.covers.bottom : 0),
  }
  const panelTitle = selectedAgent ? titleOf(selectedAgent.id) : undefined
  const showHistory = !!panelSession && !bridge.useMockData && (selectedAgent?.isMain || !!focused)

  const panelMain = showHistory ? [...shownAgents.values()].find(a => a.isMain && (sessionOf(a.id) ?? panelSession) === panelSession) : undefined
  const panelWork = {
    busy: !!panelMain && !['idle', 'complete', 'error'].includes(panelMain.state),
    tool: panelMain?.currentTool,
    queue: ownInPanel?.queue,
  }

  const isEmpty = agents.size === 0 && !bridge.useMockData

  return (
    <OpenFileProvider value={bridge.isVSCode ? openFile : null}>
    <div className="h-screen w-screen relative overflow-hidden" style={{ background: COLORS.void }}>
      {/* Empty state when no demo and no live data */}
      {isEmpty && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          <div className="text-center" style={{ fontFamily: "'SF Mono', 'Fira Code', monospace" }}>
            <div className="text-sm" style={{ color: '#66ccff80' }}>WAITING FOR AGENT SESSION</div>
            <div className="mt-2 text-xs" style={{ color: '#66ccff40' }}>Start a Claude Code session to see activity</div>
          </div>
        </div>
      )}

      {/* Canvas fills everything */}
      <AgentCanvas
        simulationRef={frameRef}
        selectedAgentId={selection.selectedAgentId}
        focusSessionId={focused}
        titleOf={titleOf}
        hoveredAgentId={selection.hoveredAgentId}
        showStats={showStats}
        showHexGrid={showHexGrid}
        zoomToFitTrigger={zoomToFitTrigger}
        pauseAutoFit={selection.contextMenu !== null}
        cover={cover}
        alone={alone}
        onToggleAlone={toggleAlone}
        focusOnRef={focusOnRef}
        onAgentClick={handleCanvasClick}
        onAgentHover={selection.setHoveredAgentId}
        onAgentDrag={updateAgentPosition}
        onContextMenu={selection.handleContextMenu}
        onToolCallClick={selection.handleToolCallClick}
        selectedToolCallId={selection.selectedToolCallId}
        onDiscoveryClick={selection.handleDiscoveryClick}
        selectedDiscoveryId={selection.selectedDiscoveryId}
        showCostOverlay={showCostOverlay}
        agentAtRef={agentAtRef}
      />

      {/* Message feed panel (top-left) */}
      {/* An open agent panel already shows its messages */}
      {!alone && !panelOpen && !focused && <MessageFeedPanel
        conversations={shownConversations}
        agents={shownAgents}
        onAgentClick={selection.handleAgentClick}
        selectedAgentId={selection.selectedAgentId}
      />}

      {/* Agent detail card (floating, tethered to node) */}
      {selectedAgent && selection.selectedAgentWorldPos && !panelSize.large && !alone && (
        <div {...stopPropagationHandlers}>
          <AgentDetailCard
            agent={selectedAgent}
            besideFiles={showFileAttention}
            onClose={selection.clearAgent}
            onRemove={selectedGhost ? () => clearGhosts([selectedGhost.id]) : undefined}
            onRemoveTeam={ghostTeam ? () => clearGhosts(ghostTeam.members.map(m => m.id)) : undefined}
          />
        </div>
      )}

      {/* Tool call detail popup */}
      {selection.selectedToolData && selection.selectedToolScreenPos && (
        <div {...stopPropagationHandlers}>
          <ToolDetailPopup
            tool={selection.selectedToolData}
            position={selection.selectedToolScreenPos}
            onClose={selection.clearTool}
          />
        </div>
      )}

      {/* Discovery detail popup */}
      {selection.selectedDiscoveryData && selection.selectedDiscoveryScreenPos && (
        <div {...stopPropagationHandlers}>
          <DiscoveryDetailPopup
            discovery={selection.selectedDiscoveryData}
            position={selection.selectedDiscoveryScreenPos}
            onClose={selection.clearDiscovery}
          />
        </div>
      )}

      {/* Chat panel (bottom-right, shown when agent selected) */}
      <AgentChatPanel
        visible={panelOpen}
        onFocus={selectedAgent ? () => focusOnRef.current?.(selectedAgent.id) : undefined}
        terminal={ownInPanel && (!selectedAgent || selectedAgent.isMain) ? <AgentTerminal key={`terminal-${ownInPanel.id}`} agentId={ownInPanel.id} /> : undefined}
        terminalFirst={!!ownInPanel && (!selectedAgent || ownInPanel.activity === 'waiting' || ownInPanel.activity === 'starting')}
        composer={ownInPanel && (!selectedAgent || selectedAgent.isMain) ? <AgentComposer key={`composer-${ownInPanel.id}`} agent={ownInPanel} onChanged={own.refresh} onClosed={() => { selection.clearAgent(); setOpenOwn(null); handleCloseSession(ownInPanel.id, false) }} /> : undefined}
        size={panelSize}
        context={selectedAgent ? `${formatTokens(selectedAgent.tokensUsed)} / ${formatTokens(selectedAgent.tokensMax)}` : undefined}
        agentName={selectedAgent?.name ?? ownInPanel?.title ?? ''}
        agentState={selectedAgent?.state ?? (ownInPanel?.activity === 'busy' ? 'thinking' : 'idle')}
        model={selectedAgent?.model}
        sessionTitle={selectedAgent && !selectedAgent.isMain ? panelTitle : undefined}
        onRename={selectedAgent?.isMain && panelSession ? name => rename(panelSession, name) : undefined}
        session={selectedAgent?.isMain && panelSession && !bridge.useMockData
          ? { sessionId: selectedAgent.runId ?? panelSession, client: selectedAgent.client, cwd: selectedAgent.cwd } : undefined}
        onGoTo={panelSession && !bridge.useMockData && canGoTo()
          ? () => goTo(panelSession, agentPath(panelTitle ?? '', panelSession)) : undefined}
        page={focus ?? undefined}
        history={showHistory ? {
          ...panelWork,
          jobs: bridge.getJobs(panelSession),
          sessionEnded: bridge.sessions.find(s => s.id === panelSession)?.status === 'completed',
          onSelect: job => {
            const id = bridge.selectedSessionId === ALL_SESSIONS ? scopedId(panelSession, job.name) : job.name
            if (shownAgents.has(id)) selection.handleAgentClick(id)
          },
        } : undefined}
        conversation={selectedConversation}
        runtime={selectedAgent?.runtime ?? sessionRuntime}
        onClose={() => { selection.clearAgent(); setOpenOwn(null) }}
      />

      {own.enabled && (
        <TaskPanel visible={tasksOpen} onClose={() => setShowTasks(false)} onOver={handleTaskOver} onDrop={handleTaskDrop} onGive={handleTaskGive} />
      )}
      {newAgent && (
        <NewAgentDialog
          {...newAgent}
          cols={Math.floor((panelSize.width - 40) / (panelSize.large ? 1.3 : 1) / 7.25)}
          onStarted={id => { selection.clearAgent(); setOpenOwn(id); void own.refresh() }}
          onClose={() => setNewAgent(null)}
        />
      )}
      {giveMenu && <GlassContextMenu position={giveMenu.at} items={giveMenu.items} onClose={() => setGiveMenu(null)} />}
      <div
        role="status" className="absolute left-1/2 -translate-x-1/2 px-3 py-1.5 rounded font-mono text-[12px] transition-opacity pointer-events-none"
        style={{ bottom: 104, zIndex: Z.contextMenu, opacity: notice ? 1 : 0, background: '#111830', border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.holoBright }}
      >
        {notice}
      </div>

      {/* Context menu */}
      {selection.contextMenu && (
        <GlassContextMenu
          position={selection.contextMenu}
          items={contextMenuItems}
          onClose={() => selection.setContextMenu(null)}
        />
      )}

      {renaming && (
        <div {...stopPropagationHandlers} style={{ position: 'fixed', left: renaming.x, top: renaming.y, zIndex: Z.contextMenu }}>
          <TitleInput
            initial={shownAgents.get(renaming.agentId)?.name ?? ''}
            onSave={name => {
              const sessionId = sessionOf(renaming.agentId) ?? bridge.selectedSessionId
              if (sessionId) rename(sessionId, name)
              setRenaming(null)
            }}
            onCancel={() => setRenaming(null)}
          />
        </div>
      )}

      {focused && (
        <button
          type="button"
          onClick={exitFocus}
          className="absolute px-2 py-1 rounded font-mono text-[11px]"
          style={{ top: alone ? 12 : TOP_BAR + 4, left: 12 + cover.left, zIndex: Z.info, background: COLORS.tabSelectedBg, border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.holoBright }}
        >
          ← Hepsi
        </button>
      )}

      {/* Floating control strip */}
      {!alone && <ControlBar
        isPlaying={isPlaying}
        speed={speed}
        currentTime={currentTime}
        totalDuration={bridge.useMockData
          ? (isReviewing ? Math.max(maxTimeReached, currentTime) : MOCK_DURATION)
          : Math.max(maxTimeReached, currentTime)
        }
        onPlayPause={handlePlayPause}
        onRestart={handleRestart}
        onSpeedChange={setSpeed}
        onSeek={(time) => {
          seekingRef.current = true
          pause()
          seekToTime(time)
          setZoomToFitTrigger(n => n + 1)
          if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current)
          resumeTimerRef.current = setTimeout(() => { resumeTimerRef.current = null; seekingRef.current = false }, TIMING.seekCompleteDelayMs)
        }}
        timelineEvents={timelineEvents}
        isReviewing={isReviewing}
        eventCount={timelineEvents.length}
        onEnterReview={handleEnterReview}
        onResumeLive={handleResumeLive}
      />}

      {/* File attention panel (slide-in from right) */}
      <FileAttentionPanel
        visible={showFileAttention && !alone}
        fileAttention={fileAttention}
        onClose={() => setShowFileAttention(false)}
        onOpenFile={bridge.isVSCode ? openFile : undefined}
      />

      {/* Session transcript panel (slide-in from right) */}
      <SessionTranscriptPanel
        visible={showTranscript && !alone}
        conversation={sessionConversation}
        runtime={sessionRuntime}
        onClose={() => setShowTranscript(false)}
      />

      {/* Timeline panel (slide-in from bottom) */}
      <TimelinePanel
        visible={showTimeline && !alone}
        timelineEntries={shownTimeline}
        currentTime={currentTime}
        onClose={() => setShowTimeline(false)}
      />

      {/* Top bar: session tabs + info/controls */}
      {!alone && <TopBar
        windowWidth={panelSize.windowWidth}
        sessions={titledSessions}
        selectedSessionId={bridge.selectedSessionId}
        sessionsWithActivity={bridge.sessionsWithActivity}
        waitingCount={bridge.waitingCount}
        showWaiting={bridge.showWaiting}
        onShowWaiting={bridge.setShowWaiting}
        onSelectSession={id => { if (id === ALL_SESSIONS) exitFocus(); bridge.selectSession(id) }}
        onCloseSession={id => handleCloseSession(id)}
        onRenameSession={rename}
        isVSCode={bridge.isVSCode}
        connectionStatus={bridge.connectionStatus}
        agentCount={agents.size}
        totalTokens={totalTokens}
        showFileAttention={showFileAttention}
        showTranscript={showTranscript}
        showCostOverlay={showCostOverlay}
        showTimeline={showTimeline}
        isMuted={isMuted}
        onTogglePanel={toggleExclusivePanel}
        onToggleTimeline={() => setShowTimeline(prev => !prev)}
        onToggleMute={handleToggleMute}
        onNewAgent={own.enabled ? () => setNewAgent({}) : undefined}
        onToggleTasks={own.enabled ? () => setShowTasks(prev => !prev) : undefined}
        showTasks={showTasks}
        ghostCount={canClear ? ghosts.size : 0}
        onClearGhosts={() => clearGhosts([...ghosts])}
      />}
    </div>
    </OpenFileProvider>
  )
}
