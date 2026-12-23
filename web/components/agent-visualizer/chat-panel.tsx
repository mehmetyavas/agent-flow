'use client'

import { CARD, Z, type AgentState } from '@/lib/agent-types'
import { COLORS, getStateColor } from '@/lib/colors'
import { TranscriptMessage } from './transcript-message'
import type { ConversationMessage } from '@/hooks/simulation/types'
import { PanelHeader, SlidingPanel, stopPropagationHandlers } from './shared-ui'
import { useAutoScroll } from '@/hooks/use-auto-scroll'
import { useEffect, useState } from 'react'
import type { usePanelWidth } from '@/hooks/use-panel-width'
import { formatModelName } from '@/lib/utils'
import { TitleInput } from './title-input'
import { JobHistory } from './job-history'
import { SessionId } from './session-id'

interface ChatPanelProps {
  visible: boolean
  agentName: string
  agentState: AgentState
  model?: string
  /** The session a sub-agent works for */
  sessionTitle?: string
  /** Set for orchestrators whose session can be renamed */
  onRename?: (name: string) => void
  /** For agents this app started: their terminal, and the box to write to them */
  terminal?: React.ReactNode
  composer?: React.ReactNode
  /** The terminal has something to answer */
  terminalFirst?: boolean
  session?: React.ComponentProps<typeof SessionId>
  history?: React.ComponentProps<typeof JobHistory>
  /** The session whose own page is open: it starts with everything the agent did */
  page?: string
  conversation: ConversationMessage[]
  runtime?: 'claude' | 'codex'
  onClose: () => void
  /** Brings up the window the agent runs in */
  onGoTo?: () => void
  /** Brings the agent up close on the canvas */
  onFocus?: () => void
  /** Shown in the header while the panel is large and hides the detail card */
  context?: string
  size: ReturnType<typeof usePanelWidth>
}

type Tab = 'messages' | 'terminal' | 'jobs'
const TAB_KEY = 'agent-flow:panel-tab'

function savedTab(): Tab | null {
  try {
    const saved = localStorage.getItem(TAB_KEY)
    return saved === 'messages' || saved === 'terminal' || saved === 'jobs' ? saved : null
  } catch { return null }
}

const STATE_TEXT: Partial<Record<AgentState, string>> = {
  idle: 'boşta', thinking: 'çalışıyor', tool_calling: 'araç kullanıyor', complete: 'bitti',
  error: 'hata', waiting_permission: 'izin bekliyor', paused: 'durdu',
}

export function AgentChatPanel({
  visible,
  agentName,
  agentState,
  model,
  sessionTitle,
  onRename,
  terminal,
  composer,
  terminalFirst = false,
  session,
  history,
  page,
  conversation,
  runtime,
  onClose,
  onGoTo,
  onFocus,
  context,
  size,
}: ChatPanelProps) {
  const { ref: logRef } = useAutoScroll(conversation.length, visible)

  const stateColor = getStateColor(agentState)
  const [editing, setEditing] = useState(false)
  useEffect(() => setEditing(false), [agentName, visible])
  const [chosen, setChosen] = useState<Tab | null>(savedTab)
  const [forced, setForced] = useState(terminalFirst)
  useEffect(() => setForced(terminalFirst), [terminalFirst, agentName])
  const [onPage, setOnPage] = useState(false)
  useEffect(() => setOnPage(!!page), [page])
  const tabs: [Tab, string][] = [
    ['messages', 'Mesajlar'],
    ...(terminal ? [['terminal', 'Terminal'] as [Tab, string]] : []),
    ...(history ? [['jobs', `İşler (${history.jobs.length})`] as [Tab, string]] : []),
  ]
  const wanted: Tab = forced ? 'terminal' : onPage ? 'jobs' : chosen ?? (history?.jobs.length ? 'jobs' : 'messages')
  const tab = tabs.some(([id]) => id === wanted) ? wanted : 'messages'
  const choose = (id: Tab) => {
    setForced(false)
    setOnPage(false)
    setChosen(id)
    try { localStorage.setItem(TAB_KEY, id) } catch { /* this visit only */ }
  }

  return (
    <SlidingPanel
      visible={visible}
      position={size.position}
      zIndex={Z.chatPanel}
      width={size.width}
      {...stopPropagationHandlers}
    >
      {!size.compact && <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Pencereyi genişlet"
        className="absolute top-0 bottom-0"
        style={{ left: -5, width: 10, cursor: 'ew-resize', zIndex: 1, touchAction: 'none' }}
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) size.setWidth(window.innerWidth - 12 - e.clientX)
        }}
      />}
      <div className="glass-card" style={{ background: '#0b1020f5', ...(size.large ? { height: '100%' } : {}) }}>
       <div style={{
         display: 'flex', flexDirection: 'column', overflow: 'hidden',
         ...(size.large ? { height: '100%', zoom: 1.3 } : { maxHeight: CARD.chat.maxHeight - 26 }),
       }}>
        <PanelHeader
          onClose={onClose}
          className="mb-2 flex-shrink-0"
          actions={
            <>
              {onGoTo && !session && <button type="button" className="icon-button" onClick={onGoTo} aria-label="Çalıştığı pencereye git" title="Çalıştığı pencereye git">↗</button>}
              {onFocus && <button type="button" className="icon-button" onClick={onFocus} aria-label="Ajana odaklan" title="Ajana odaklan">◎</button>}
              <button type="button" className="icon-button" onClick={size.toggle} aria-label={size.expanded ? 'Pencereyi küçült' : 'Pencereyi büyüt'} title={size.expanded ? 'Küçült' : 'Büyüt'}>
                {size.expanded ? '⤡' : '⤢'}
              </button>
            </>
          }
        >
          <div
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: stateColor, boxShadow: `0 0 6px ${stateColor}` }}
          />
          <div className="min-w-0">
            {editing && onRename ? (
              <TitleInput
                initial={agentName}
                onSave={name => { onRename(name); setEditing(false) }}
                onCancel={() => setEditing(false)}
              />
            ) : (
              <div className="flex items-start gap-1">
                <span className="text-[11px] font-mono break-words line-clamp-2 min-w-0" style={{ color: COLORS.textPrimary }}>
                  {agentName}
                </span>
                {onRename && (
                  <button type="button" onClick={() => setEditing(true)} aria-label="Oturumu yeniden adlandır" title="Yeniden adlandır" style={{ color: COLORS.textMuted }}>
                    ✎
                  </button>
                )}
              </div>
            )}
            <div className="text-[9px] font-mono break-words" style={{ color: stateColor + '90' }}>
              {model ? `${formatModelName(model)} · ` : ''}{STATE_TEXT[agentState] ?? agentState}
              {size.large && context && <span style={{ color: COLORS.textDim }}> · {context}</span>}
              {sessionTitle && <span style={{ color: COLORS.textDim }}> · {sessionTitle}</span>}
            </div>
          </div>
        </PanelHeader>

        {session && <SessionId key={session.sessionId} {...session} onGoTo={onGoTo} />}

        {tabs.length > 1 && (
          <div role="tablist" className="panel-tabs">
            {tabs.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => choose(id)}>{label}</button>
            ))}
          </div>
        )}
        {tab === 'terminal' && terminal}

        {/* Messages */}
        {tab === 'messages' && <div
          ref={logRef}
          className="flex-1 overflow-y-auto overflow-x-hidden break-words space-y-1.5 mb-2"
          style={{ minHeight: CARD.chat.messagesMinHeight, maxHeight: size.large ? undefined : CARD.chat.messagesMaxHeight }}
        >
          {conversation.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <p className="text-[10px] font-mono" style={{ color: COLORS.textMuted }}>
                Henüz mesaj yok
              </p>
            </div>
          ) : (
            conversation.map((msg) => (
              <TranscriptMessage key={msg.id} message={msg} assistantLabel={runtime === 'codex' ? 'CODEX' : 'CLAUDE'} />
            ))
          )}
        </div>}

        {tab === 'jobs' && history && (
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pr-1 mb-2" style={{ minHeight: CARD.chat.messagesMinHeight }}>
            <JobHistory key={session?.sessionId} {...history} />
          </div>
        )}

        {composer}
       </div>
      </div>
    </SlidingPanel>
  )
}
