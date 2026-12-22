'use client'

import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useClickOutside } from '@/hooks/use-click-outside'

/** A button that opens a small sheet under itself */
export function Popover({ label, name, align = 'left', children }: {
  label: ReactNode
  /** What it opens, for screen readers */
  name: string
  align?: 'left' | 'right'
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useClickOutside(ref, close)
  return (
    <div
      ref={ref} className="relative min-w-0"
      onKeyDown={e => { if (open && e.key === 'Escape') { e.stopPropagation(); close() } }}
    >
      <button type="button" className="bar-button max-w-full" aria-label={name} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {label}
      </button>
      {open && <div className="bar-popover" style={{ [align]: 0 }}>{children(close)}</div>}
    </div>
  )
}
