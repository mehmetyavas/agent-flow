'use client'

import { useRef } from 'react'
import { COLORS } from '@/lib/colors'
import { TITLE_MAX } from '@/lib/session-titles'

/** Rename in place: Enter and leaving the field save, Esc gives up */
export function TitleInput({ initial, onSave, onCancel }: {
  initial: string
  onSave: (name: string) => void
  onCancel: () => void
}) {
  const done = useRef(false)
  const finish = (save: boolean, value: string) => {
    if (done.current) return
    done.current = true
    if (save) onSave(value)
    else onCancel()
  }
  return (
    <input
      autoFocus
      aria-label="Oturum adı (boş bırakılırsa kendiliğinden gelen başlık)"
      defaultValue={initial.slice(0, TITLE_MAX)}
      maxLength={TITLE_MAX}
      onFocus={e => e.currentTarget.select()}
      onBlur={e => finish(true, e.currentTarget.value)}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(true, e.currentTarget.value)
        else if (e.key === 'Escape') finish(false, '')
      }}
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      className="px-1.5 py-0.5 rounded font-mono text-[11px] outline-none min-w-0 w-48"
      style={{ background: COLORS.void, border: `1px solid ${COLORS.holoBase}`, color: COLORS.textPrimary }}
    />
  )
}
