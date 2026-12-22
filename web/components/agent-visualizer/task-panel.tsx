'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Z } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { api, filterTasks, type DropOutcome, type Task } from '@/lib/own-agents'
import { PanelHeader, SlidingPanel, stopPropagationHandlers } from './shared-ui'

const DRAG_START = 6
const SHOWN = 200
const FLY_MS = 220
const STATE = { todo: '○', doing: '◐', blocked: '⊘' } as const
const HINT: Record<DropOutcome, string> = {
  start: 'Bırak: hemen başlar', ask: 'Bırak: sıraya al ya da alt ajana ver',
  foreign: 'Bu ajan dışarıda açıldı, iş verilemez', new: 'Bırak: yeni ajan aç',
}

interface TaskPanelProps {
  visible: boolean
  onClose: () => void
  /** What dropping at this point of the window would do; also marks the target */
  onOver: (at: { x: number; y: number } | null) => DropOutcome | null
  onDrop: (task: Task, at: { x: number; y: number }) => void
  /** Without dragging: choose the agent from a list opened at the button */
  onGive: (task: Task, at: { x: number; y: number }) => void
}

export function TaskPanel({ visible, onClose, onOver, onDrop, onGive }: TaskPanelProps) {
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [error, setError] = useState('')
  const [project, setProject] = useState('')
  const [query, setQuery] = useState('')
  const [held, setHeld] = useState<{ task: Task; x: number; y: number; outcome: DropOutcome | null; thrown?: boolean } | null>(null)
  const downRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    if (!visible) return
    api('GET', 'tasks').then(r => r.json()).then(t => { setTasks(t); setError('') }, e => setError(e.message))
  }, [visible])

  const projects = useMemo(() => {
    const counts = new Map<string, number>()
    for (const t of tasks ?? []) counts.set(t.project, (counts.get(t.project) ?? 0) + 1)
    return [...counts]
  }, [tasks])
  const found = useMemo(() => filterTasks(tasks ?? [], project, query), [tasks, project, query])

  const letGo = () => { downRef.current = null; setHeld(null); onOver(null) }

  return (
    <>
      <SlidingPanel visible={visible} position={{ left: 12, top: 48, bottom: 64 }} offset={-20} zIndex={Z.sidePanel} width="min(340px, calc(100vw - 24px))" {...stopPropagationHandlers}>
        <div className="glass-card h-full flex flex-col font-mono text-[11px]" style={{ background: '#0b0e1c' }} inert={!visible} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }}>
          <PanelHeader onClose={onClose}><span className="text-[13px]" style={{ color: COLORS.textPrimary }}>Görevler</span></PanelHeader>
          <div className="flex gap-1.5 mb-2">
            <input
              type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Ara" aria-label="Görev ara"
              className="flex-1 min-w-0 rounded px-2 py-1" style={{ background: COLORS.holoBg03, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }}
            />
            <select
              value={project} onChange={e => setProject(e.target.value)} aria-label="Proje"
              className="rounded px-1 py-1 max-w-[45%]" style={{ background: '#0b0e1c', border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }}
            >
              <option value="">Tüm projeler</option>
              {projects.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
            </select>
          </div>
          {error && <p role="alert" style={{ color: COLORS.error }}>{error}</p>}
          {tasks?.length === 0 && <p style={{ color: COLORS.textMuted }}>Görev bulunamadı. ~/.agent-flow/config.json içindeki tasksDir klasörünü denetle.</p>}
          <ul className="flex-1 overflow-y-auto space-y-1.5 pr-1">
            {found.slice(0, SHOWN).map(task => (
              <li
                key={`${task.file}:${task.line}`}
                className="rounded p-2 select-none"
                style={{ background: COLORS.holoBg03, border: `1px solid ${COLORS.holoBorder06}`, cursor: held ? 'grabbing' : 'grab', touchAction: 'pan-y', opacity: held?.task === task ? 0.4 : 1 }}
                onPointerDown={e => {
                  if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
                  downRef.current = { x: e.clientX, y: e.clientY }
                  e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={e => {
                  const down = downRef.current
                  if (!down || (!held && Math.hypot(e.clientX - down.x, e.clientY - down.y) < DRAG_START)) return
                  const at = { x: e.clientX, y: e.clientY }
                  setHeld({ task, ...at, outcome: onOver(at) })
                }}
                onPointerUp={e => {
                  const at = { x: e.clientX, y: e.clientY }
                  const outcome = held?.outcome
                  if (!outcome) return letGo()
                  downRef.current = null
                  onOver(null)
                  setHeld({ task, ...at, outcome, thrown: true })
                  setTimeout(() => setHeld(null), FLY_MS)
                  onDrop(task, at)
                }}
                onPointerCancel={letGo}
              >
                <div className="flex items-start gap-1.5">
                  <span aria-hidden style={{ color: task.state === 'blocked' ? COLORS.error : COLORS.holoBright }}>{STATE[task.state]}</span>
                  <span className="flex-1 min-w-0 line-clamp-3 break-words" title={task.text} style={{ color: COLORS.textPrimary }}>{task.text}</span>
                  <button
                    type="button" aria-label={`Ajana ver: ${task.text.slice(0, 80)}`} className="px-1.5 rounded flex-shrink-0"
                    style={{ background: COLORS.toggleInactive, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }}
                    onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onGive(task, { x: r.right + 6, y: r.top }) }}
                  >
                    Ver
                  </button>
                </div>
                <div className="mt-1 text-[9px] truncate" style={{ color: COLORS.textMuted }}>
                  {[task.plane, task.project, task.section].filter(Boolean).join(' · ')}
                </div>
              </li>
            ))}
          </ul>
          {found.length > SHOWN && <p className="pt-1.5" style={{ color: COLORS.textMuted }}>İlk {SHOWN} iş gösteriliyor, toplam {found.length}. Aramayı daralt.</p>}
        </div>
      </SlidingPanel>

      {held && (
        <div
          aria-hidden
          className="fixed pointer-events-none font-mono text-[11px] motion-reduce:transition-none"
          style={{
            left: held.x, top: held.y, width: 240, zIndex: Z.contextMenu,
            transform: `translate(-50%, -50%) scale(${held.thrown ? 0.15 : 1})`, opacity: held.thrown ? 0 : 1,
            transition: held.thrown ? `transform ${FLY_MS}ms ease-in, opacity ${FLY_MS}ms ease-in` : undefined,
          }}
        >
          <div className="rounded p-2 line-clamp-2" style={{ background: '#111830', border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.textPrimary }}>{held.task.text}</div>
          {held.outcome && !held.thrown && (
            <div className="mt-1 text-center" style={{ color: held.outcome === 'foreign' ? COLORS.error : COLORS.holoBright }}>{HINT[held.outcome]}</div>
          )}
        </div>
      )}
    </>
  )
}
