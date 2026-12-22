/**
 * What a session was asked to do and every sub-agent job it launched, read from its transcript lines.
 * Display data only: it never spawns or changes anything on the canvas.
 */

import { ORCHESTRATOR_NAME, resolveSubagentChildName, SYSTEM_CONTENT_PREFIXES } from './constants'
import type { AgentJob } from './protocol'

export const HISTORY_MAX = 200
export const HISTORY_TEXT_MAX = 600
/** Results are what people open the list for */
export const HISTORY_RESULT_MAX = 2000

type Notification = { toolUseId: string; status: string; summary: string } | null

function record(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? v as Record<string, unknown> : {}
}

function text(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(b => record(b).text).filter(t => typeof t === 'string').join('\n')
}

/** The line's own text: queued messages and attachments carry it outside `message` */
function lineText(entry: Record<string, unknown>): string {
  if (entry.type === 'queue-operation') return text(entry.content)
  if (entry.type === 'attachment') return text(record(entry.attachment).prompt)
  return entry.type === 'user' ? text(record(entry.message).content) : ''
}

/** A sub-agent's final report, which arrives as a message apart from its notification */
function handback(line: string): { agentId: string; report: string } | null {
  const m = /^\s*<agent-message from="([\w-]+)">\s*\[Subagent hand-back\][\s\S]*?The report follows:\n([\s\S]*?)(?:\n<\/agent-message>|$)/.exec(line)
  return m && { agentId: m[1], report: m[2].replace(/^ {2}/gm, '').trim().slice(0, HISTORY_RESULT_MAX) }
}

/** What a notification says when the report went by message instead */
const SENT_APART = /^This agent's report was delivered to you as a message from "([\w-]+)"/

/** The user's own words in a line, or '' when it is not a request from them */
export function requestText(entry: Record<string, unknown>): string {
  if (entry.isMeta || entry.isCompactSummary || entry.isSidechain) return ''
  const attachment = record(entry.attachment)
  // Written while the agent was working, it is stored as an attachment
  const queued = entry.type === 'attachment' && attachment.type === 'queued_command'
  if (entry.type !== 'user' && !queued) return ''
  if (queued && (attachment.isMeta || attachment.commandMode !== 'prompt')) return ''
  const origin = record(queued ? attachment.origin : entry.origin).kind
  if (origin !== undefined && origin !== 'human') return ''
  const words = (queued ? text(attachment.prompt) : text(record(entry.message).content))
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
    .replace(/^Spoken on a voice call[^:\n]*:\s*/, '')
  return words === 'Tool loaded.' || SYSTEM_CONTENT_PREFIXES.some(p => words.startsWith(p)) ? '' : words
}

const INTERRUPTED = '[Request interrupted by user'

const clip = (s: string) => s.slice(0, HISTORY_TEXT_MAX)

export class AgentHistory {
  private jobs = new Map<string, AgentJob>()
  private requests = new Map<string, AgentJob>()
  private lastRequest = ''
  /** Claude's agent id → the name it was launched with */
  private names = new Map<string, string>()
  /** SendMessage calls waiting to learn whether they woke an agent */
  private messages = new Map<string, string>()

  /** Claude's agent id → its latest report */
  private reports = new Map<string, string>()
  /** Claude's agent id → the finished job still without its report */
  private unreported = new Map<string, string>()

  all(): AgentJob[] {
    return [...this.requests.values(), ...this.jobs.values()]
  }

  /** What the job of a launch reported, once it is known */
  reportOf(toolUseId: string): string | undefined {
    return this.jobs.get(toolUseId)?.summary
  }

  /** Read one transcript line; returns the jobs it added or changed */
  read(entry: Record<string, unknown>, notification: Notification): AgentJob[] {
    const time = Date.parse(String(entry.timestamp)) || Date.now()
    const changed = this.readRequest(entry, time)
    const sent = handback(lineText(entry))
    if (sent) {
      this.reports.set(sent.agentId, sent.report)
      const job = this.jobs.get(this.unreported.get(sent.agentId) ?? '')
      this.unreported.delete(sent.agentId)
      if (job) changed.push(this.put({ ...job, summary: sent.report }))
    }
    if (notification) {
      const job = this.jobs.get(notification.toolUseId)
      // The same notification is written up to three times
      if (job?.status === 'running') {
        const status = notification.status === 'completed' ? 'done'
          : notification.status === 'failed' ? 'error' : 'stopped'
        const agentId = SENT_APART.exec(notification.summary)?.[1]
        const report = agentId && this.reports.get(agentId)
        if (agentId && !report) this.unreported.set(agentId, job.id)
        if (agentId) this.reports.delete(agentId)
        const summary = agentId ? report ?? '' : notification.summary.slice(0, HISTORY_RESULT_MAX)
        changed.push(this.put({ ...job, status, end: time, summary }))
      }
    }
    // Other line types can hold copies of earlier messages
    if (entry.type !== 'user' && entry.type !== 'assistant') return changed
    const content = record(entry.message).content
    if (!Array.isArray(content)) return changed
    for (const raw of content) {
      const block = record(raw)
      if (block.type === 'tool_use' && typeof block.id === 'string') {
        const input = record(block.input)
        if ((block.name === 'Agent' || block.name === 'Task') && !this.jobs.has(block.id)) {
          changed.push(this.put({
            id: block.id, name: resolveSubagentChildName(input), status: 'running', start: time,
            task: clip(String(input.prompt || input.description || '')),
            ...(typeof input.model === 'string' ? { model: input.model } : {}),
          }))
        } else if (block.name === 'SendMessage') {
          this.messages.set(block.id, clip(String(input.message || input.content || '')))
        }
      } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const id = block.tool_use_id
        const message = this.messages.get(id)
        if (message !== undefined) {
          this.messages.delete(id)
          const agentId = /resumedAgentId\W+([0-9a-z]+)/.exec(JSON.stringify(block.content) ?? '')?.[1]
          const name = agentId ? this.names.get(agentId) : undefined
          if (name && !this.jobs.has(id)) changed.push(this.put({ id, name, status: 'running', start: time, task: message }))
          continue
        }
        const job = this.jobs.get(id)
        if (!job) continue
        const launch = record(entry.toolUseResult)
        if (typeof launch.agentId === 'string') this.names.set(launch.agentId, job.name)
        const model = typeof launch.resolvedModel === 'string' ? launch.resolvedModel : job.model
        const async = launch.status === 'async_launched' || launch.isAsync === true
        const next: AgentJob = async
          ? { ...job, ...(model ? { model } : {}) }
          : {
            ...job, ...(model ? { model } : {}),
            status: block.is_error ? 'error' : 'done', end: time, summary: text(block.content).slice(0, HISTORY_RESULT_MAX),
          }
        if (job.status === 'running') changed.push(this.put(next))
      }
    }
    return changed
  }

  /** A request is done when the agent ends its turn, or when the next one comes */
  private readRequest(entry: Record<string, unknown>, time: number): AgentJob[] {
    const last = this.requests.get(this.lastRequest)
    const words = requestText(entry)
    if (words.startsWith(INTERRUPTED)) {
      return last?.status === 'running' ? [this.put({ ...last, status: 'stopped', end: time }, this.requests)] : []
    }
    if (words) {
      const id = String(entry.uuid ?? `request:${time}`)
      if (this.requests.has(id)) return []
      this.lastRequest = id
      return [
        ...(last?.status === 'running' ? [this.put({ ...last, status: 'done', end: time }, this.requests)] : []),
        this.put({ id, kind: 'request', name: ORCHESTRATOR_NAME, status: 'running', start: time, task: words.slice(0, HISTORY_RESULT_MAX) }, this.requests),
      ]
    }
    if (entry.type !== 'assistant' || entry.isSidechain || !last) return []
    const message = record(entry.message)
    const summary = text(message.content).trim().slice(0, HISTORY_RESULT_MAX)
    const ended = message.stop_reason === 'end_turn'
    // Later turns nobody asked for, such as a background task's end, add their final answer only
    if (last.status !== 'running' ? !ended || !summary : !ended && !summary) return []
    return [this.put({
      ...last, ...(summary ? { summary } : {}), ...(ended && last.status === 'running' ? { status: 'done' as const, end: time } : {}),
    }, this.requests)]
  }

  private put(job: AgentJob, list = this.jobs): AgentJob {
    list.set(job.id, job)
    while (list.size > HISTORY_MAX) list.delete(list.keys().next().value!)
    return job
  }
}
