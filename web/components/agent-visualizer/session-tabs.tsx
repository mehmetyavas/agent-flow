'use client'

import { useEffect, useRef, useCallback, useState } from 'react'
import { TitleInput } from './title-input'
import { COLORS } from '@/lib/colors'
import { ALL_SESSIONS } from '@/lib/all-sessions'
import type { SessionInfo } from '@/lib/vscode-bridge'

interface SessionTabsProps {
  sessions: SessionInfo[]
  selectedSessionId: string | null
  sessionsWithActivity: Set<string>
  onSelectSession: (id: string) => void
  onCloseSession: (id: string) => void
  onRenameSession: (id: string, name: string) => void
  /** One under the other, inside a menu */
  vertical?: boolean
}

export function SessionTabs({
  sessions,
  selectedSessionId,
  sessionsWithActivity,
  onSelectSession,
  onCloseSession,
  onRenameSession,
  vertical = false,
}: SessionTabsProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  const setButtonRef = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) buttonRefs.current.set(id, el)
    else buttonRefs.current.delete(id)
  }, [])

  // Scroll selected tab into view whenever it changes
  useEffect(() => {
    if (!selectedSessionId) return
    const el = buttonRefs.current.get(selectedSessionId)
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [selectedSessionId])

  return (
    <div className={vertical ? 'flex flex-col gap-1' : 'flex gap-1'}>
      <button
        ref={(el) => setButtonRef(ALL_SESSIONS, el)}
        onClick={() => onSelectSession(ALL_SESSIONS)}
        aria-pressed={selectedSessionId === ALL_SESSIONS}
        className="bar-button"
      >
        Hepsi ({sessions.length})
      </button>
      {sessions.map(session => {
        const isSelected = session.id === selectedSessionId
        const isActive = session.status === 'active'
        const hasActivity = sessionsWithActivity.has(session.id)
        // Green dot: session is active, OR has unseen background activity
        const showGreen = isActive || hasActivity
        if (editing === session.id) {
          return (
            <TitleInput
              key={session.id}
              initial={session.label}
              onSave={name => { onRenameSession(session.id, name); setEditing(null) }}
              onCancel={() => setEditing(null)}
            />
          )
        }
        return (
          <button
            key={session.id}
            ref={(el) => setButtonRef(session.id, el)}
            onClick={() => onSelectSession(session.id)}
            onDoubleClick={() => setEditing(session.id)}
            onContextMenu={e => { e.preventDefault(); setEditing(session.id) }}
            onKeyDown={e => { if (e.key === 'F2') setEditing(session.id) }}
            title={session.label}
            aria-label={`${session.label} (yeniden adlandırmak için F2)`}
            className="group bar-button"
            aria-pressed={isSelected}
          >
            <span
              className="inline-block w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{
                background: showGreen ? COLORS.complete : COLORS.idle + '40',
                boxShadow: showGreen ? `0 0 4px ${COLORS.complete}` : 'none',
                animation: hasActivity && !isSelected ? 'pulse 1.5s infinite' : 'none',
              }}
            />
            <span className="truncate" style={{ maxWidth: vertical ? '28ch' : '18ch', flex: vertical ? 1 : undefined, textAlign: 'left' }}>{session.label}</span>
            <span
              className="px-1 opacity-0 group-hover:opacity-80 transition-opacity cursor-pointer"
              style={{ color: COLORS.tabClose, fontSize: 10, lineHeight: '12px' }}
              onClick={(e) => {
                e.stopPropagation()
                onCloseSession(session.id)
              }}
            >
              ✕
            </span>
          </button>
        )
      })}
    </div>
  )
}
