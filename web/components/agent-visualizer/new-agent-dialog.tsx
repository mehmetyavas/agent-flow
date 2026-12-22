'use client'

import { useEffect, useRef, useState } from 'react'
import { Z } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { api, type Job } from '@/lib/own-agents'
import { stopPropagationHandlers } from './shared-ui'

const MODELS = [['', 'Varsayılan model'], ['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']]
const field = { background: '#0b0e1c', border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }

interface NewAgentDialogProps {
  /** Given to the agent as soon as it is ready */
  job?: Job
  project?: string
  /** Width of the terminal it will be shown in */
  cols: number
  onStarted: (id: string) => void
  onClose: () => void
}

export function NewAgentDialog({ job, project, cols, onStarted, onClose }: NewAgentDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const [folders, setFolders] = useState<string[]>([])
  const [cwd, setCwd] = useState('')
  const [title, setTitle] = useState(project ?? '')
  const [model, setModel] = useState('')
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)

  useEffect(() => {
    ref.current?.showModal()
    api('GET', 'folders').then(r => r.json()).then(({ folders, projects }: { folders: string[]; projects: Record<string, string> }) => {
      setFolders(folders)
      const match = project && (projects[project] ?? folders.find(f => f.split(/[/\\]/).pop()!.toLowerCase() === project.toLowerCase()))
      if (match) setCwd(current => current || match)
    }).catch(e => setError(e.message))
  }, [project])

  const start = async () => {
    setStarting(true)
    try {
      const { id } = await (await api('POST', 'agents', { cwd: cwd.trim(), title, model, cols })).json()
      onStarted(id)
      if (job) await api('POST', `agents/${id}/jobs`, job)
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setStarting(false)
    }
  }

  return (
    <dialog
      ref={ref}
      {...stopPropagationHandlers}
      onKeyDown={e => e.stopPropagation()}
      onClose={onClose}
      aria-labelledby="new-agent-title"
      className="m-auto rounded-lg p-4 font-mono text-[12px] backdrop:bg-black/50"
      style={{ width: 'min(420px, calc(100vw - 24px))', background: '#0d1122', border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.textPrimary, zIndex: Z.contextMenu }}
    >
      <form className="space-y-3" onSubmit={e => { e.preventDefault(); void start() }}>
        <h2 id="new-agent-title" className="text-[14px]">Yeni ajan</h2>
        {job && <p className="line-clamp-3" style={{ color: COLORS.textMuted }}>İlk işi: {job.label}</p>}
        <label className="block space-y-1">
          <span>Klasör</span>
          <input autoFocus required list="agent-folders" value={cwd} onChange={e => setCwd(e.target.value)} className="w-full rounded px-2 py-1.5" style={field} />
          <datalist id="agent-folders">{folders.map(f => <option key={f} value={f} />)}</datalist>
        </label>
        <label className="block space-y-1">
          <span>Ad</span>
          <input required maxLength={60} value={title} onChange={e => setTitle(e.target.value)} className="w-full rounded px-2 py-1.5" style={field} />
        </label>
        <label className="block space-y-1">
          <span>Model</span>
          <select value={model} onChange={e => setModel(e.target.value)} className="w-full rounded px-2 py-1.5" style={field}>
            {MODELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {error && <p role="alert" style={{ color: COLORS.error }}>{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => ref.current?.close()} className="px-3 py-1.5 rounded" style={{ color: COLORS.textMuted }}>Vazgeç</button>
          <button type="submit" disabled={starting} className="px-3 py-1.5 rounded disabled:opacity-50" style={{ background: COLORS.tabSelectedBg, border: `1px solid ${COLORS.tabSelectedBorder}`, color: COLORS.holoBright }}>
            {starting ? 'Açılıyor…' : 'Aç'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
