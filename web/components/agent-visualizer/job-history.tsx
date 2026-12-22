'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { COLORS } from '@/lib/colors'
import { formatModelName } from '@/lib/utils'
import { byRequest, formatDuration, groupJobs, jobRole } from '@/lib/job-history'
import type { AgentJob } from '@/lib/bridge-types'
import type { QueuedJob } from '@/lib/own-agents'

const STATUS = {
  running: { text: 'çalışıyor', color: COLORS.tool_calling },
  done: { text: 'bitti', color: COLORS.complete },
  stopped: { text: 'durduruldu', color: COLORS.paused },
  error: { text: 'hata', color: COLORS.error },
}

/** Answers are Markdown, shown here as text */
const plain = (text = '') => text.replace(/\*\*|^#+ /gm, '')

const clock = (ms: number) => new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })

function dayName(ms: number): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000)
  return days <= 0 ? 'Bugün' : days === 1 ? 'Dün' : new Date(ms).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', weekday: 'long' })
}

interface RowProps {
  job: AgentJob
  status: keyof typeof STATUS
  title: string
  tool?: string
  open: boolean
  onToggle: () => void
}

function JobRow({ job, status: state, title, tool, open, onToggle }: RowProps) {
  const status = STATUS[state] ?? STATUS.done
  const end = job.end ?? (state === 'running' ? Date.now() : undefined)
  const request = job.kind === 'request'
  return (
    <div className="job-row" style={{ borderLeftColor: status.color }}>
      <button type="button" className="w-full text-left" aria-expanded={open} onClick={onToggle}>
        <span className={`break-words ${open ? 'whitespace-pre-wrap' : request ? 'line-clamp-2' : ''}`} style={{ color: COLORS.textPrimary }}>{title}</span>
        <span className="block" style={{ color: COLORS.textMuted }}>
          <span style={{ color: status.color }}>{status.text}{state === 'running' && tool ? `: ${tool}` : ''}</span>
          {job.model ? ` · ${formatModelName(job.model)}` : ''}
          {` · ${clock(job.start)}`}
          {end ? ` · ${formatDuration(end - job.start)}` : ''}
        </span>
        {job.summary && !open && (
          <span className="line-clamp-2 break-words mt-0.5" style={{ color: COLORS.textDim }}>{plain(job.summary)}</span>
        )}
      </button>
      {open && (
        <div className="mt-1 whitespace-pre-wrap break-words" style={{ color: COLORS.textDim }}>
          <p style={{ color: request ? COLORS.textDim : COLORS.textPrimary }}>
            {plain(job.summary) || (state === 'running' ? 'Henüz bitmedi' : 'Sonuç kaydedilmemiş')}
          </p>
          {job.task && !request && (
            <details className="mt-1">
              <summary className="cursor-pointer">Verilen iş</summary>
              {job.task}
            </details>
          )}
        </div>
      )}
    </div>
  )
}

const Heading = ({ children }: { children: React.ReactNode }) => (
  <h3 className="mb-1" style={{ color: COLORS.textDim }}>{children}</h3>
)

/** All an agent was asked, newest first, with the sub-agents that worked on it */
export function JobHistory({ jobs, sessionEnded, busy, tool, queue = [], onSelect }: {
  jobs: AgentJob[]
  /** A job still open in an ended session will not finish */
  sessionEnded: boolean
  /** The main agent is working, and with what */
  busy: boolean
  tool?: string
  queue?: QueuedJob[]
  onSelect: (job: AgentJob) => void
}) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const select = useRef(onSelect)
  useEffect(() => { select.current = onSelect })
  const groups = useMemo(() => byRequest(jobs), [jobs])
  const working = !sessionEnded && jobs.some(j => j.status === 'running')
  // The page renders on every frame; the list only needs to when something in it changes
  const second = working ? Math.floor(Date.now() / 1000) : 0

  const list = useMemo(() => {
    const row = (job: AgentJob, title: string) => {
      const over = job.kind === 'request' && !busy ? 'done' : 'running'
      const status = job.status !== 'running' ? job.status : sessionEnded ? 'stopped' : over
      return (
        <JobRow
          key={job.id} job={job} status={status} title={title} open={expanded === job.id}
          tool={job.kind === 'request' ? tool : undefined}
          onToggle={() => {
            setExpanded(e => e === job.id ? null : job.id)
            if (job.kind !== 'request') select.current(job)
          }}
        />
      )
    }
    let day = ''
    return groups.map(({ request, jobs: own }) => {
      if (!request) return (
        <section key="earlier" className="space-y-2">
          {groups.length > 1 && <Heading>Daha önceki alt ajanlar</Heading>}
          {groupJobs(own).map(g => <div key={g.task}><Heading>{g.task}</Heading>{g.jobs.map(j => row(j, jobRole(j)))}</div>)}
        </section>
      )
      const name = dayName(request.start)
      const heading = name !== day && <Heading>{name}</Heading>
      day = name
      return (
        <section key={request.id}>
          {heading}
          {row(request, request.task)}
          {own.length > 0 && <div className="pl-4" role="group" aria-label="Bu işteki alt ajanlar">{own.map(j => row(j, j.name))}</div>}
        </section>
      )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `second` keeps running times current
  }, [groups, expanded, busy, tool, sessionEnded, second])

  return (
    <div className="font-mono text-[10px] space-y-2">
      {queue.length > 0 && (
        <section>
          <Heading>Sırada</Heading>
          {queue.map(q => <div key={q.id} className="job-row break-words" style={{ borderLeftColor: COLORS.textMuted, color: COLORS.textPrimary }}>{q.label}</div>)}
        </section>
      )}
      {jobs.length === 0 && queue.length === 0 && <p style={{ color: COLORS.textMuted }}>Henüz iş yok</p>}
      {list}
    </div>
  )
}
