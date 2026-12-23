'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { COLORS } from '@/lib/colors'

export const folderName = (folder: string) => folder.split(/[/\\]/).filter(Boolean).pop() ?? folder

interface FolderFieldProps {
  folders: string[]
  value: string
  /** Typed so far: narrows the list, or is a path of its own */
  onChange: (value: string) => void
  onPick: (folder: string) => void
  style: React.CSSProperties
}

/** Folder to start in: picked from the list, or typed as a full path */
export function FolderField({ folders, value, onChange, onPick, style }: FolderFieldProps) {
  const id = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(true)
  const [active, setActive] = useState(-1)
  const words = value.toLocaleLowerCase('tr').split(/\s+/).filter(Boolean)
  // Once one is picked, the others are still there to change to
  const shown = folders.includes(value) ? folders
    : folders.filter(f => words.every(w => f.toLocaleLowerCase('tr').includes(w)))

  useEffect(() => { listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' }) }, [active])

  const pick = (folder: string) => { onPick(folder); setOpen(false); setActive(-1) }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (shown.length) setActive(i => e.key === 'ArrowDown' ? (i + 1) % shown.length : (i <= 0 ? shown.length : i) - 1)
    } else if (e.key === 'Enter' && open && shown[active]) {
      e.preventDefault()
      pick(shown[active])
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      setOpen(false)
    }
  }

  return (
    <div className="space-y-1">
      <label htmlFor={id}>Klasör</label>
      <input
        id={id} autoFocus required role="combobox" autoComplete="off" spellCheck={false}
        aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined}
        placeholder="Ara ya da tam yolu yaz"
        value={value}
        onChange={e => { onChange(e.target.value); setOpen(true); setActive(-1) }}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className="w-full rounded px-2 py-1.5" style={style}
      />
      {open && shown.length > 0 && (
        <ul ref={listRef} id={`${id}-list`} role="listbox" aria-label="Klasörler" className="max-h-52 overflow-y-auto rounded" style={{ ...style, colorScheme: 'dark' }}
          // Keeps the focus in the field, so the list does not close before the click
          onMouseDown={e => e.preventDefault()}>
          {shown.map((f, i) => (
            <li key={f} id={`${id}-${i}`} role="option" aria-selected={f === value} title={f}
              onClick={() => pick(f)} onMouseMove={() => setActive(i)}
              className="px-2 py-1.5 truncate cursor-pointer"
              style={{ background: i === active || f === value ? COLORS.tabSelectedBg : undefined }}>
              {folderName(f)}
            </li>
          ))}
        </ul>
      )}
      {open && shown.length === 0 && folders.length > 0 && <p style={{ color: COLORS.textMuted }}>Listede yok; tam yol yazabilirsin.</p>}
    </div>
  )
}
