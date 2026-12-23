'use client'

import { useEffect, useState } from 'react'
import { COLORS } from '@/lib/colors'
import { resumeCommand, type AgentClient } from '@/lib/resume-command'

/** Which session this is, where it runs, and how to go there or continue it in a terminal */
export function SessionId({ sessionId, client, cwd, onGoTo }: { sessionId: string; client?: AgentClient; cwd?: string; onGoTo?: () => void }) {
  const [copied, setCopied] = useState<string | null>(null)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const command = resumeCommand(client, sessionId, cwd)
  const copy = (what: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => setCopied(what), () => setCopied('failed'))
  }
  const button = (what: string, label: string, text: string) => (
    <button
      type="button"
      onClick={() => copy(what, text)}
      title={`Kopyala: ${text}`}
      aria-label={`${label} kopyala`}
      className="px-1.5 py-0.5 rounded flex-shrink-0"
      style={{ background: COLORS.toggleInactive, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }}
    >
      {copied === what ? 'Kopyalandı ✓' : `⧉ ${label}`}
    </button>
  )
  return (
    <div className="mb-2 flex-shrink-0 font-mono text-[9px] flex flex-wrap items-center justify-between gap-x-3 gap-y-1" style={{ color: COLORS.textDim }}>
      <div className="min-w-0 select-text">
        {cwd && <div className="truncate" title={cwd}>{cwd}</div>}
        <div className="truncate" title={sessionId}>{sessionId}</div>
      </div>
      <div className="flex flex-wrap gap-1">
        {onGoTo && (
          <button type="button" onClick={onGoTo} className="px-2 py-0.5 rounded flex-shrink-0"
            style={{ background: COLORS.tabSelectedBg, border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.holoBright }}>
            ↗ Çalıştığı yere git
          </button>
        )}
        {button('id', 'Kimlik', sessionId)}
        {command && button('command', 'Devam komutu', command)}
        {copied === 'failed' && <span role="alert">Kopyalanamadı, elle seç</span>}
      </div>
    </div>
  )
}
