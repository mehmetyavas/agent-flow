'use client'

import { CARD, Z, type AgentState } from '@/lib/agent-types'
import { COLORS, getStateColor } from '@/lib/colors'
import { formatTokens, formatModelName, toolTitle } from '@/lib/utils'
import { GlassCard } from './glass-card'
import { PanelHeader, ProgressBar } from './shared-ui'

interface AgentDetailCardProps {
  agent: {
    id: string
    name: string
    state: AgentState
    model?: string
    tokensUsed: number
    tokensMax: number
    toolCalls: number
    timeAlive: number
    currentTool?: string
  }
  onClose: () => void
  /** Set for dead agents only: clears them off the screen, nothing else */
  onRemove?: () => void
  onRemoveTeam?: () => void
  /** The Files panel is open in the top right corner */
  besideFiles?: boolean
}

export function AgentDetailCard({
  agent,
  onClose,
  onRemove,
  onRemoveTeam,
  besideFiles,
}: AgentDetailCardProps) {
  const contextPercent = Math.round((agent.tokensUsed / agent.tokensMax) * 100)
  const stateColor = getStateColor(agent.state)

  // Above the chat panel, so the agents keep the rest of the screen. A short
  // window or an open Files panel leaves no room there: middle-left instead.
  const height = typeof window !== 'undefined' ? window.innerHeight : 0
  const place = !besideFiles && height >= CARD.detail.height + CARD.chat.maxHeight + 130
    ? { right: 12, top: 48, width: CARD.chat.width }
    : { left: CARD.margin, top: Math.max(100, (height - CARD.detail.height) / 2), width: CARD.detail.width }

  return (
    <GlassCard
      visible={true}
      className="agent-detail-card"
      style={{
        position: 'absolute',
        ...place,
        zIndex: Z.detailCard,
      }}
    >
      <PanelHeader onClose={onClose} className="mb-3">
        <div
          className="w-2 h-2 rounded-full"
          style={{ background: stateColor, boxShadow: `0 0 8px ${stateColor}` }}
        />
        <div className="flex flex-col min-w-0">
          <span className="text-xs font-mono break-words" style={{ color: COLORS.textPrimary }}>
            {agent.name}
          </span>
          {agent.model && (
            <span className="text-[9px] font-mono" style={{ color: COLORS.textDim }}>
              {formatModelName(agent.model)}
            </span>
          )}
        </div>
      </PanelHeader>

      {/* Context bar */}
      <div className="mb-3">
        <div className="flex justify-between mb-1">
          <span className="text-[10px]" style={{ color: COLORS.textMuted }}>Bağlam</span>
          <span className="text-[10px] font-mono" style={{ color: COLORS.textDim }}>
            {formatTokens(agent.tokensUsed)} / {formatTokens(agent.tokensMax)} ({contextPercent}%)
          </span>
        </div>
        <ProgressBar percent={contextPercent} color={stateColor} />
      </div>

      {/* Stats row */}
      <div className="flex gap-3 mb-3 text-[10px] font-mono" style={{ color: COLORS.textDim }}>
        <span>{agent.toolCalls} araç</span>
        <span>{agent.timeAlive.toFixed(1)} sn</span>
        <span className="capitalize" style={{ color: stateColor }}>{agent.state}</span>
      </div>

      {/* Current tool */}
      {agent.currentTool && (
        <div
          className="mb-3 px-2 py-1.5 rounded text-[10px] font-mono flex items-center gap-2"
          style={{
            background: COLORS.toolIndicatorBg,
            border: `1px solid ${COLORS.toolIndicatorBorder}`,
            color: COLORS.toolIndicatorText,
          }}
        >
          <span className="animate-spin inline-block">⚙</span>
          {toolTitle(agent.currentTool)}
        </div>
      )}

      {onRemove && (
        <div className="flex gap-1 text-[10px] font-mono">
          {([['Kapat', onRemove], ['Ekibi kapat', onRemoveTeam]] as const).map(([label, action]) => action && (
            <button
              key={label}
              type="button"
              onClick={action}
              aria-label={`${label}: ${agent.name}`}
              className="px-1.5 py-0.5 rounded transition-all"
              style={{ background: COLORS.toggleInactive, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textMuted }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

    </GlassCard>
  )
}
