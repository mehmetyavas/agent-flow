/** Agents the standalone app started itself: the only ones the page can talk to */
import { ALL_SESSIONS, sessionOf } from './all-sessions'

export interface QueuedJob { id: string; label: string; text: string; taskId?: string }

export interface OwnAgent {
  /** Also the session id */
  id: string
  title: string
  cwd: string
  model?: string
  activity: 'starting' | 'idle' | 'busy' | 'waiting' | 'exited'
  queue: QueuedJob[]
  /** Size of its terminal */
  cols: number
  rows: number
}

export interface Task {
  id: string
  project: string
  section: string
  text: string
  state: 'todo' | 'doing' | 'blocked'
  plane?: string
  file: string
  line: number
}

export type Job = Omit<QueuedJob, 'id'>

const pageKey = () => typeof document === 'undefined' ? undefined
  : document.querySelector<HTMLMetaElement>('meta[name="agent-flow-key"]')?.content

/** False in VS Code, the dev server and the demo, which cannot start agents */
export const canStartAgents = () => !!pageKey()

/** `body`: a picture goes as it is, anything else as JSON */
export async function api(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const raw = body instanceof Blob
  const res = await fetch(`/api/${path}`, {
    method, signal,
    headers: { 'x-agent-flow-key': pageKey() ?? '', ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  })
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: '' }))
    throw new Error(res.status === 403 ? 'Sayfa eskidi, yenile' : error || 'İstek başarısız')
  }
  return res
}

export function taskJob(task: Task): Job {
  const label = task.plane ? `${task.plane} · ${task.text}` : task.text
  return {
    label: label.slice(0, 120),
    taskId: task.id,
    text: [
      `Görev (${[task.project, task.section, task.plane].filter(Boolean).join(' › ')}):`,
      task.text, '', `Kaynak: ${task.file}:${task.line}`,
    ].join('\n'),
  }
}

export const forSubAgent = (job: Job) => ({
  text: 'Elindeki işi bırakma. Şu görevi bir alt ajan açıp ona ver, bitince sonucunu bana özetle:', pasted: job.text,
})

/** The app's own agent behind a node on the canvas; a sub-agent stands for its orchestrator */
export function ownAgentAt(own: readonly OwnAgent[], nodeId: string, selected: string | null): OwnAgent | undefined {
  const session = sessionOf(nodeId) ?? (selected === ALL_SESSIONS ? null : selected)
  return own.find(a => a.id === session && a.activity !== 'exited')
}

export type DropOutcome = 'start' | 'ask' | 'foreign' | 'new'

/** What letting a task go there would do */
export function dropOutcome(nodeId: string | null, agent: OwnAgent | undefined): DropOutcome {
  if (!nodeId) return 'new'
  if (!agent) return 'foreign'
  return agent.activity === 'idle' && agent.queue.length === 0 ? 'start' : 'ask'
}

export function filterTasks(tasks: readonly Task[], project: string, query: string): Task[] {
  const fold = (s: string) => s.toLocaleLowerCase('tr')
  const words = fold(query).split(/\s+/).filter(Boolean)
  return tasks.filter(t => (!project || t.project === project)
    && words.every(w => fold(`${t.plane ?? ''} ${t.project} ${t.section} ${t.text}`).includes(w)))
}
