/** The round faces that stand for the orchestrators while the app window is away */
import type { AgentEvent, AgentJob, SessionInfo } from './bridge-types'
import { agentPath } from './agent-address'
import { formatDuration } from './job-history'
import { staysClosed, type Closed } from './closed-agents'
import { hiddenAsWaiting } from './waiting-sessions'
import type { OwnAgent } from './own-agents'

export const MASCOT_PATH = '/maskot'
/** How long a finished job stays news */
export const NEWS_MS = 14_000
export const MASCOTS_MAX = 7
/** An agent without work for this long has no face; the main screen still lists it */
export const RECENT_MS = 10 * 60_000
/** A permission wait is a guess from silence, so it must not last for ever */
const ASKING_MAX_MS = 30 * 60_000

interface Entry {
  session: SessionInfo
  jobs: Map<string, AgentJob>
  model?: string
  askingSince?: number
  /** Last work seen here; the session's own time is only as fresh as its last announcement */
  workedAt?: number
  /** Tool calls without an answer yet */
  steps: Map<string, { text: string; at: number }>
  news?: { job: AgentJob; at: number }
  /** Requests that ended while we watched and have not been told yet, with when */
  ended?: Map<string, number>
}

export type MascotWorld = Map<string, Entry>

export type RelayMessage =
  | { type: 'session-list'; sessions: SessionInfo[] }
  | { type: 'session-started'; session: SessionInfo }
  | { type: 'session-ended'; sessionId: string }
  | { type: 'session-updated'; sessionId: string; label: string }
  | { type: 'agent-event'; event: AgentEvent }
  | { type: 'agent-event-batch'; events: AgentEvent[] }

export interface Mascot {
  id: string
  title: string
  path: string
  hue: number
  state: 'busy' | 'idle' | 'asking' | 'happy' | 'sad'
  /** Sub-agents at work under it */
  helpers: number
  bubble?: { head: string; text: string }
  /** Started from the page, so it can be answered from here */
  own?: OwnAgent
  /** What the last request was and what came of it */
  last?: { task: string; status: AgentJob['status']; summary?: string }
  /** The tool call it has been on the longest */
  step?: { text: string; at: number }
}

const finished = (job: AgentJob) => job.status !== 'running'

function applyJobs(entry: Entry, jobs: unknown, now: number) {
  if (!Array.isArray(jobs)) return
  for (const job of jobs as AgentJob[]) {
    if (typeof job?.id !== 'string') continue
    const before = entry.jobs.get(job.id)
    entry.jobs.set(job.id, job)
    // Only what ends while we watch is news, not the history sent on connecting
    const justEnded = before ? !finished(before) : now - (job.end ?? 0) < 5000 && entry.jobs.size > jobs.length
    if (finished(job) && justEnded) {
      entry.news = { job, at: now }
      if (job.kind === 'request') (entry.ended ??= new Map()).set(job.id, now)
    }
    else if (entry.news?.job.id === job.id) entry.news.job = job
  }
}

function applyEvent(world: MascotWorld, event: AgentEvent, now: number) {
  const entry = event.sessionId ? world.get(event.sessionId) : undefined
  if (!entry) return
  if (event.type === 'agent_history') return applyJobs(entry, event.payload.jobs, now)
  const { toolUseId, tool, args, preview } = event.payload
  if (typeof toolUseId === 'string') {
    if (event.type === 'tool_call_start') {
      const at = entry.session.startTime + event.time * 1000
      entry.steps.set(toolUseId, { text: oneLine(String(preview || [tool, args].filter(Boolean).join(': '))).slice(0, 300), at })
      // A call whose end never came must not pile up
      if (entry.steps.size > 50) entry.steps.delete(entry.steps.keys().next().value!)
    } else if (event.type === 'tool_call_end') entry.steps.delete(toolUseId)
  }
  if (event.type === 'permission_requested') entry.askingSince = now
  else if (event.type !== 'context_update') entry.askingSince = undefined
}

export function applyMessage(world: MascotWorld, message: RelayMessage, now: number): void {
  const add = (session: SessionInfo) => {
    const known = world.get(session.id)
    if (known) known.session = { ...session, status: 'active' }
    else world.set(session.id, { session, jobs: new Map(), steps: new Map() })
  }
  switch (message.type) {
    case 'session-list': {
      const ids = new Set(message.sessions.map(s => s.id))
      for (const id of world.keys()) if (!ids.has(id)) world.delete(id)
      for (const s of message.sessions) {
        add(s)
        world.get(s.id)!.session = s
      }
      break
    }
    case 'session-started': add(message.session); break
    case 'session-ended': {
      const entry = world.get(message.sessionId)
      if (entry) entry.session = { ...entry.session, status: 'completed' }
      break
    }
    case 'session-updated': {
      const entry = world.get(message.sessionId)
      if (entry) entry.session = { ...entry.session, label: message.label }
      break
    }
    case 'agent-event': {
      const { type, sessionId } = message.event
      const entry = sessionId ? world.get(sessionId) : undefined
      // The past of a session found waiting is sent as events too, and is not work
      if (entry && !entry.session.waiting && type !== 'agent_history' && type !== 'context_update') entry.workedAt = now
      applyEvent(world, message.event, now)
      break
    }
    case 'agent-event-batch': for (const e of message.events) applyEvent(world, e, now); break
  }
}

/** Nothing that ended before the faces came on screen is news */
export function forgetNews(world: MascotWorld): void {
  for (const entry of world.values()) entry.news = undefined
}

/** The report of a job can come a moment after its end */
const REPORT_MS = 1500

export interface Notice { session: string; title: string; text: string }

/** Requests that have ended, each given once. What the user stopped is no news to them */
export function takeNotices(world: MascotWorld, now: number): Notice[] {
  const notices: Notice[] = []
  for (const [session, entry] of world) {
    for (const [id, at] of entry.ended ?? []) {
      if (now - at < REPORT_MS) continue
      entry.ended!.delete(id)
      const job = entry.jobs.get(id)
      if (!job || (job.status !== 'done' && job.status !== 'error')) continue
      const { head, text } = newsBubble({ job })
      notices.push({ session, title: head, text: text.slice(0, 300) })
    }
  }
  return notices
}

const oneLine = (text: string) => text.replace(/[*`#]+/g, '').replace(/\s+/g, ' ').trim()

const HEAD: Record<AgentJob['status'], string> = { running: '…', done: '✓', stopped: '■ durduruldu', error: '✕ hata' }

function newsBubble({ job }: { job: AgentJob }) {
  const took = job.end ? formatDuration(job.end - job.start) : ''
  const own = job.kind === 'request'
  return {
    head: [`${HEAD[job.status]} ${own ? '' : oneLine(job.name)}`.trim(), took].filter(Boolean).join(' · '),
    text: oneLine(job.summary || (own ? job.task : `İşi: ${job.task || job.name}`)),
  }
}

export function hueOf(id: string): number {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  // Eight well separated colours, away from the red and amber that mean trouble
  return [195, 265, 160, 310, 220, 130, 285, 178][h % 8]
}

function isRecent({ session, jobs, workedAt = 0 }: Entry, now: number): boolean {
  if (now - Math.max(session.lastActivityTime, workedAt) < RECENT_MS) return true
  // A long build is silent but still work; what a waiting session left open is not
  return !session.waiting && [...jobs.values()].some(j => !finished(j))
}

/** An agent of ours says itself whether it waits; it may do so before it has a session at all */
function withOwn(mascot: Mascot, own: OwnAgent): Mascot {
  if (own.activity === 'waiting') {
    return { ...mascot, own, state: 'asking', bubble: { head: 'Sana sorusu var', text: 'Cevap vermek için tıkla.' } }
  }
  return mascot.state === 'asking' ? { ...mascot, own, state: 'busy', bubble: undefined } : { ...mascot, own }
}

export function mascotsOf(
  world: MascotWorld, titles: ReadonlyMap<string, string>, closed: Closed, now: number, own: readonly OwnAgent[] = [], showWaiting = true,
): Mascot[] {
  const ours = new Map(own.filter(a => a.activity !== 'exited').map(a => [a.id, a]))
  const needed = (id: string) => ['waiting', 'busy'].includes(ours.get(id)?.activity ?? '')
  const known = [...world.values()]
    .filter(entry => isRecent(entry, now) || needed(entry.session.id))
    .filter(({ session }) => session.status === 'active' && !hiddenAsWaiting(session, showWaiting) && !staysClosed(closed, session.id, session.lastActivityTime))
    .sort((a, b) => a.session.startTime - b.session.startTime)
    .map(({ session, jobs, askingSince, news, steps }): Mascot => {
      const running = [...jobs.values()].filter(j => j.status === 'running')
      const asking = askingSince !== undefined && now - askingSince < ASKING_MAX_MS
      const fresh = news && now - news.at < NEWS_MS ? news : undefined
      const title = titles.get(session.id) ?? session.label
      const request = [...jobs.values()].filter(j => j.kind === 'request').sort((a, b) => b.start - a.start)[0]
      const step = [...steps.values()].sort((a, b) => a.at - b.at)[0]
      const mascot: Mascot = {
        id: session.id, title, path: agentPath(title, session.id), hue: hueOf(session.id),
        helpers: running.filter(j => j.kind !== 'request').length,
        state: asking ? 'asking' : fresh ? (fresh.job.status === 'done' ? 'happy' : 'sad') : running.length ? 'busy' : 'idle',
        bubble: asking ? { head: 'Seni bekliyor olabilir', text: step ? step.text : 'Bir adımda takıldı, onay istiyor olabilir.' }
          : fresh && newsBubble(fresh),
        last: request && { task: request.task, status: request.status, summary: request.summary },
        step: running.length || asking ? step : undefined,
      }
      const agent = ours.get(session.id)
      return agent ? withOwn(mascot, agent) : mascot
    })
  const starting = [...ours.values()].filter(a => !world.has(a.id)).map(a => withOwn({
    id: a.id, title: titles.get(a.id) ?? a.title, path: agentPath(a.title, a.id), hue: hueOf(a.id), helpers: 0,
    state: a.activity === 'busy' ? 'busy' : 'idle',
  }, a))
  return [...known, ...starting]
}
