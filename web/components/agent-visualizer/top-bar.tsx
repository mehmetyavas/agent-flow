"use client"

import { memo } from "react"
import { Z } from "@/lib/agent-types"
import { COLORS } from "@/lib/colors"
import { formatTokens } from "@/lib/utils"
import { agentCost } from "./canvas/draw-cost"
import { ALL_SESSIONS } from "@/lib/all-sessions"
import { SessionTabs } from "./session-tabs"
import { Popover } from "./popover"
import type { SessionInfo, ConnectionStatus } from "@/lib/bridge-types"

// ─── Mute/Unmute SVG Icons ───────────────────────────────────────────────────

function MutedIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="23" y1="9" x2="17" y2="15" />
      <line x1="17" y1="9" x2="23" y2="15" />
    </svg>
  )
}

function UnmutedIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    </svg>
  )
}

// ─── Toggle Button ──────────────────────────────────────────────────────────

function ToggleButton({ active, onClick, children, label }: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  label?: string
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} aria-label={label} title={label} className="bar-button">
      {children}
    </button>
  )
}

/** Rough width of the session tabs, to know when a menu is the better fit */
const tabsWidth = (sessions: SessionInfo[]) =>
  sessions.reduce((sum, s) => sum + Math.min(18, s.label.length) * 6.7 + 50, 90)
/** Below this the lesser controls go into a menu */
const FULL_BAR = 1180
const CONTROLS_W = { full: 930, short: 460 }

// ─── Connection Status Indicator ────────────────────────────────────────────

function ConnectionIndicator({ status }: { status: ConnectionStatus }) {
  const color = status === 'watching' ? COLORS.complete
    : status === 'connected' ? COLORS.idle : COLORS.error
  const label = status === 'watching' ? 'LIVE'
    : status === 'connected' ? 'CONNECTED' : 'OFFLINE'

  return (
    <span className="flex items-center gap-1.5">
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ background: color, boxShadow: `0 0 4px ${color}` }}
      />
      {label}
    </span>
  )
}

// ─── Top Bar ────────────────────────────────────────────────────────────────

export interface TopBarProps {
  // Session tabs
  sessions: SessionInfo[]
  selectedSessionId: string | null
  sessionsWithActivity: Set<string>
  onSelectSession: (id: string) => void
  onCloseSession: (id: string) => void
  onRenameSession: (id: string, name: string) => void
  // Connection
  isVSCode: boolean
  connectionStatus: ConnectionStatus
  // Stats
  agentCount: number
  totalTokens: number
  // Panel toggles
  showFileAttention: boolean
  showTranscript: boolean
  showCostOverlay: boolean
  showTimeline: boolean
  isMuted: boolean
  onTogglePanel: (panel: 'files' | 'transcript' | 'cost') => void
  onToggleTimeline: () => void
  onToggleMute: () => void
  /** Present where agents can be started */
  onNewAgent?: () => void
  onToggleTasks?: () => void
  showTasks?: boolean
  /** Open sessions without recent work */
  waitingCount: number
  showWaiting: boolean
  onShowWaiting: (show: boolean) => void
  /** Dead agents on screen */
  ghostCount: number
  onClearGhosts: () => void
  windowWidth: number
}

export const TopBar = memo(function TopBar({
  sessions, selectedSessionId, sessionsWithActivity,
  onSelectSession, onCloseSession, onRenameSession,
  isVSCode, connectionStatus,
  agentCount, totalTokens,
  showFileAttention, showTranscript, showCostOverlay, showTimeline, isMuted,
  onTogglePanel, onToggleTimeline, onToggleMute,
  waitingCount, showWaiting, onShowWaiting,
  ghostCount, onClearGhosts, onNewAgent, onToggleTasks, showTasks = false, windowWidth,
}: TopBarProps) {
  const full = windowWidth >= FULL_BAR
  const asMenu = tabsWidth(sessions) > windowWidth - (full ? CONTROLS_W.full : CONTROLS_W.short)
  const selected = selectedSessionId === ALL_SESSIONS || !selectedSessionId
    ? `Hepsi (${sessions.length})` : sessions.find(s => s.id === selectedSessionId)?.label ?? ''
  const tabs = (vertical: boolean, done?: () => void) => (
    <SessionTabs
      sessions={sessions}
      selectedSessionId={selectedSessionId}
      sessionsWithActivity={sessionsWithActivity}
      onSelectSession={id => { onSelectSession(id); done?.() }}
      onCloseSession={onCloseSession}
      onRenameSession={onRenameSession}
      vertical={vertical}
    />
  )

  const stats = (
    <span className="whitespace-nowrap tabular-nums">
      {agentCount} ajan · {formatTokens(totalTokens)} token
      <span style={{ color: COLORS.complete + 'b0', marginLeft: 6 }}>~${agentCost(totalTokens).toFixed(2)}</span>
    </span>
  )
  const extras = (
    <>
      <ToggleButton active={showFileAttention} onClick={() => onTogglePanel('files')}>Dosyalar</ToggleButton>
      <ToggleButton active={showTranscript} onClick={() => onTogglePanel('transcript')}>Sohbet</ToggleButton>
      <ToggleButton active={showCostOverlay} onClick={() => onTogglePanel('cost')}>Maliyet</ToggleButton>
      <ToggleButton active={showTimeline} onClick={onToggleTimeline}>Zaman çizgisi</ToggleButton>
      <ToggleButton active={!isMuted} onClick={onToggleMute} label={isMuted ? 'Sesi aç' : 'Sesi kapat'}>
        {isMuted ? <MutedIcon /> : <UnmutedIcon />}
      </ToggleButton>
    </>
  )
  const clear = ghostCount > 0 && (
    <button type="button" className="bar-button" onClick={onClearGhosts} aria-label={`Biten ${ghostCount} ajanı ekrandan kaldır`}>
      Bitenleri temizle ({ghostCount})
    </button>
  )

  return (
    <div className="absolute top-3 left-3 right-3 flex items-center gap-2 font-mono text-[11px]" style={{ zIndex: Z.topBar, color: COLORS.textDim }}>
      {sessions.length > 1 && (asMenu
        ? <Popover name="Oturum seç" label={<><span className="truncate">{selected}</span><span aria-hidden>▾</span></>}>{close => tabs(true, close)}</Popover>
        : tabs(false))}

      <div className="flex-1" />

      <div className="flex items-center gap-2 flex-shrink-0">
        {isVSCode && <ConnectionIndicator status={connectionStatus} />}
        {full && stats}
        {onNewAgent && <button type="button" className="bar-button bar-button-strong" onClick={onNewAgent}>＋ Ajan</button>}
        {(waitingCount > 0 || !showWaiting) && (
          <ToggleButton active={showWaiting} onClick={() => onShowWaiting(!showWaiting)}>Bekleyenler ({waitingCount})</ToggleButton>
        )}
        {onToggleTasks && <ToggleButton active={showTasks} onClick={onToggleTasks}>Görevler</ToggleButton>}
        {full ? <>{clear}{extras}</> : (
          <Popover name="Diğer seçenekler" align="right" label="⋯">
            {() => <div className="flex flex-col gap-1"><div className="px-2 py-1">{stats}</div>{clear}{extras}</div>}
          </Popover>
        )}
      </div>
    </div>
  )
})
