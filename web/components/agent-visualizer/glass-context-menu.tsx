'use client'

import { useEffect, useRef } from 'react'
import { Z, TIMING } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { GlassCard } from './glass-card'
import { useClickOutside } from '@/hooks/use-click-outside'
import { stopPropagationHandlers } from './shared-ui'

interface ContextMenuProps {
  position: { x: number; y: number }
  items: Array<{
    label: string
    onClick: () => void
    danger?: boolean
    disabled?: boolean
    separator?: boolean
  }>
  onClose: () => void
}

export function GlassContextMenu({ position, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)

  useClickOutside(ref, onClose, TIMING.contextMenuDelayMs)

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    // The card mounts its buttons after the first render
    const focusFirst = setTimeout(() => ref.current?.querySelector('button')?.focus(), 50)
    // Esc belongs to the menu first, before the canvas shortcuts
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      clearTimeout(focusFirst)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation()
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled')]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus()
  }

  return (
    <div
      ref={ref}
      {...stopPropagationHandlers}
      onKeyDown={onKeyDown}
      role="menu"
      style={{
        position: 'fixed',
        // Opened near an edge, the whole menu still has to fit
        left: Math.max(8, Math.min(position.x, window.innerWidth - 310)),
        top: Math.max(8, Math.min(position.y, window.innerHeight - 50 - items.length * 29)),
        zIndex: Z.contextMenu,
        width: 'max-content',
        maxWidth: 'min(300px, calc(100vw - 16px))',
      }}
    >
      <GlassCard
        visible={true}
        style={{ minWidth: 160, background: '#0d1122' }}
      >
        <div className="py-1">
          {items.map((item, i) =>
            item.separator ? (
              <div key={i} className="my-1 h-px" style={{ background: COLORS.holoBg10 }} />
            ) : (
              <button
                key={i}
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  item.onClick()
                  onClose()
                }}
                className="w-full px-3 py-1.5 text-left text-[11px] font-mono transition-colors rounded enabled:hover:bg-white/10 disabled:opacity-50"
                style={{ color: item.danger ? COLORS.error : COLORS.textPrimary }}
              >
                {item.label}
              </button>
            )
          )}
        </div>
      </GlassCard>
    </div>
  )
}
