/** What a session was asked and its sub-agents did, as listed in the side panel */
import type { AgentJob } from './bridge-types'
import type { SimulationEvent } from './agent-types'
import { parseTeam } from './teams'

export const JOBS_KEPT = 200

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} sn` : s < 3600 ? `${Math.floor(s / 60)} dk ${s % 60} sn` : `${Math.floor(s / 3600)} sa ${Math.floor(s / 60) % 60} dk`
}

export function mergeJobs(jobs: Map<string, AgentJob>, incoming: unknown): void {
  if (!Array.isArray(incoming)) return
  for (const job of incoming as AgentJob[]) {
    if (typeof job?.id === 'string' && typeof job.name === 'string') jobs.set(job.id, job)
  }
  // Requests and sub-agent jobs have their own limits: many of one must not push out the other
  for (const kind of ['request', undefined]) {
    const ids = [...jobs.values()].filter(j => j.kind === kind).map(j => j.id)
    for (const id of ids.slice(0, -JOBS_KEPT)) jobs.delete(id)
  }
}

/** For runtimes that send no history: what their spawn and completion events tell */
export function jobsFromEvents(events: readonly SimulationEvent[], startTime: number): AgentJob[] {
  const jobs: AgentJob[] = []
  const open = new Map<string, AgentJob>()
  for (const { type, payload, time } of events) {
    const name = String(payload.name ?? '')
    if (type === 'agent_spawn' && !payload.isMain && name && !open.has(name)) {
      const job: AgentJob = {
        id: `${name}:${jobs.length}`, name, status: 'running', start: startTime + time * 1000,
        task: String(payload.task ?? '').slice(0, 600),
        ...(typeof payload.model === 'string' ? { model: payload.model } : {}),
      }
      jobs.push(job)
      open.set(name, job)
    } else if (type === 'agent_complete') {
      const job = open.get(name)
      if (!job) continue
      job.status = 'done'
      job.end = startTime + time * 1000
      open.delete(name)
    }
  }
  return jobs.slice(-JOBS_KEPT)
}

/** The same for what the user asked: their messages to the main agent */
export function requestsFromEvents(events: readonly SimulationEvent[], startTime: number): AgentJob[] {
  const requests: AgentJob[] = []
  let main = 'orchestrator'
  for (const { type, payload, time } of events) {
    const at = startTime + time * 1000
    const last = requests.at(-1)
    if (type === 'agent_spawn' && payload.isMain) main = String(payload.name)
    else if (type === 'message' && payload.agent === main) {
      const content = String(payload.content ?? '')
      if (payload.role === 'user') {
        if (last?.status === 'running') { last.status = 'done'; last.end = at }
        requests.push({ id: `request:${requests.length}`, kind: 'request', name: main, status: 'running', start: at, task: content })
      } else if (payload.role !== 'thinking' && last) last.summary = content
    } else if ((type === 'agent_idle' || type === 'agent_complete') && payload.name === main && last?.status === 'running') {
      last.status = 'done'
      last.end = at
    }
  }
  return requests.slice(-JOBS_KEPT)
}

export interface RequestGroup { request: AgentJob | null; jobs: AgentJob[] }

/** Newest first: each request with the sub-agent jobs launched for it; earlier jobs come last, without one */
export function byRequest(all: readonly AgentJob[]): RequestGroup[] {
  const newest = [...all].sort((a, b) => b.start - a.start)
  const groups: RequestGroup[] = newest.filter(j => j.kind === 'request').map(request => ({ request, jobs: [] }))
  const rest: AgentJob[] = []
  for (const job of newest) {
    if (job.kind === 'request') continue
    const group = groups.find(g => g.request!.start <= job.start)
    ;(group?.jobs ?? rest).push(job)
  }
  return rest.length ? [...groups, { request: null, jobs: rest }] : groups
}

export interface JobGroup { task: string; jobs: AgentJob[] }

/** Newest first, grouped by the `[Task] role` tag of the name */
export function groupJobs(jobs: readonly AgentJob[]): JobGroup[] {
  const groups = new Map<string, AgentJob[]>()
  for (const job of [...jobs].sort((a, b) => b.start - a.start)) {
    const task = parseTeam(job.name)?.team ?? 'Diğer'
    const list = groups.get(task)
    if (list) list.push(job)
    else groups.set(task, [job])
  }
  return [...groups].map(([task, list]) => ({ task, jobs: list }))
}

export function jobRole(job: AgentJob): string {
  return parseTeam(job.name)?.role ?? job.name
}
