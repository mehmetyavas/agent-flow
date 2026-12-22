/**
 * Watches agents that run outside Claude Code: opencode (any model it routes to,
 * e.g. DeepSeek or Qwen) and the Antigravity CLI (`agy`, Gemini).
 *
 * Both are read-only sources. When a Claude agent starts one through its Bash
 * tool, the external agent is attached under that Claude agent in the same tab,
 * so a chain such as "Opus → DeepSeek → sub-agent" renders as one tree.
 * Otherwise it gets a tab of its own.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { AgentEvent, SessionInfo } from './protocol'
import {
  ACTIVE_SESSION_AGE_S, ARGS_MAX, MESSAGE_MAX, ORCHESTRATOR_NAME, PREVIEW_MAX, RESULT_MAX, TASK_MAX,
} from './constants'

const POLL_MS = 1500
/** A launch is read from the transcript slightly before or after the run appears. */
const BACKGROUND_LAUNCH_MS = 60_000
const LAUNCH_END_SLACK_MS = 3_000
const LAUNCH_AFTER_MS = 8_000
/** Wait this long for a matching launch before giving a run its own tab. */
const LINK_GRACE_MS = 8_000
/** Steps replayed when a run is first seen. */
const CATCH_UP_STEPS = 40
const NAME_MAX = 24

export interface ExternalStep {
  key: string
  kind: 'message' | 'tool'
  role?: 'user' | 'assistant' | 'thinking'
  text?: string
  tool?: string
  input?: Record<string, unknown>
  status?: 'running' | 'done' | 'error'
  output?: string
}

export interface ExternalRun {
  id: string
  parentId: string | null
  title: string
  model: string | null
  createdAt: number
  updatedAt: number
  finished: boolean
  tokens: number
  steps: ExternalStep[]
}

export interface ExternalSource {
  /** Runs updated since `since` (ms), parents before children. */
  read(since: number): ExternalRun[]
  dispose(): void
}

interface Launch {
  sessionId: string
  agent: string
  toolUseId: string
  command: string
  at: number
  /** Last moment a run can still belong to this launch; open while the command runs. */
  until: number
  runs: number
}

interface Attached {
  sessionId: string
  name: string
  parent: string | null
  finished: boolean
  model: string | null
  tokens: number
  steps: Map<string, string>
  ownTab: boolean
  startedAt: number
  updatedAt: number
}

export interface ExternalAgentsDelegate {
  emit(event: AgentEvent): void
  lifecycle(type: 'started' | 'ended', sessionId: string, label: string): void
  elapsed(sessionId: string): number
  /** Called when an external agent works inside a Claude session's tab. */
  touch(sessionId: string): void
}

/** Matches a command that starts an external agent: the name in command position,
 *  and for opencode its `run` subcommand, so `which opencode` doesn't count.
 *  Wrapper scripts can be added through AGENT_FLOW_LAUNCHERS (comma-separated). */
export function launchPattern(extra = process.env.AGENT_FLOW_LAUNCHERS ?? ''): RegExp {
  const names = ['agy', 'evren', ...extra.split(',').map(s => s.trim()).filter(Boolean)]
    .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const start = String.raw`(?:^|[;&|(\n]|\b(?:do|then|else)\s)\s*`
  const prefix = String.raw`(?:(?:\w+=\S*|nohup|exec|command|time|timeout\s+\S+|bash|sh|zsh|node|python3?)\s+)*`
  const dir = String.raw`["']?(?:[^\s"';&|]*/)?`
  return new RegExp(`${start}${prefix}${dir}(?:opencode["']?\\s+(?:[^;&|\\n]*?\\s)?run\\b|(?:${names.join('|')})(?:\\.\\w+)?["']?(?=\\s|$))`)
}

/** Lowercased, whitespace-free text: survives quoting and line breaks. */
function squash(text: string): string {
  return text.replace(/[\s"'\\]+/g, '').toLowerCase()
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v)
}

function summarize(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  const v = input.command ?? input.CommandLine ?? input.filePath ?? input.file_path ?? input.AbsolutePath
    ?? input.pattern ?? input.description ?? input.query ?? input.url ?? Object.values(input)[0]
  return str(v).slice(0, ARGS_MAX)
}

export class ExternalAgentsWatcher {
  private attached = new Map<string, Attached>()
  private launches: Launch[] = []
  private timer: NodeJS.Timeout | null = null
  private readonly pattern = launchPattern()

  constructor(
    private readonly delegate: ExternalAgentsDelegate,
    private readonly sources: ExternalSource[],
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.poll()
    this.timer = setInterval(() => this.poll(), POLL_MS)
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    for (const s of this.sources) s.dispose()
  }

  /** Feed every Claude event through here so launches can be linked to runs. */
  observe(event: AgentEvent): void {
    if (!event.sessionId || event.payload.tool !== 'Bash') return
    const toolUseId = str(event.payload.toolUseId)
    if (event.type === 'tool_call_end') {
      const l = this.launches.find(x => x.toolUseId === toolUseId && x.until === Infinity)
      if (!l) return
      const background = /in (?:the )?background/i.test(str(event.payload.result)) || /(?:^|[^&])&\s*(?:$|\n|disown)/.test(l.command)
      l.until = this.now() + (background ? BACKGROUND_LAUNCH_MS : LAUNCH_END_SLACK_MS)
      return
    }
    if (event.type !== 'tool_call_start') return
    const input = event.payload.inputData as { command?: unknown } | undefined
    const command = str(input?.command) || str(event.payload.args)
    if (!this.pattern.test(command)) return
    this.launches.push({
      sessionId: event.sessionId, agent: str(event.payload.agent), toolUseId, command,
      at: this.now(), until: Infinity, runs: 0,
    })
    if (this.launches.length > 200) this.launches.shift()
  }

  getActiveSessions(): SessionInfo[] {
    return [...this.attached.values()].filter(a => a.ownTab).map(a => ({
      id: a.sessionId, label: a.name, status: a.finished ? 'completed' : 'active',
      startTime: a.startedAt, lastActivityTime: a.updatedAt,
    }))
  }

  poll(): void {
    const since = this.now() - ACTIVE_SESSION_AGE_S * 1000
    for (const source of this.sources) {
      let runs: ExternalRun[] = []
      try { runs = source.read(since) } catch { /* store locked or mid-write: next poll */ }
      for (const run of runs) this.update(run)
    }
    // A killed process never writes its end. Close it; new activity revives it.
    for (const a of this.attached.values()) {
      if (!a.finished && a.updatedAt < since) this.finish(a, 'no activity')
    }
  }

  /** The prompt inside the command is proof. Otherwise, with parallel launches,
   *  runs appear in launch order: oldest launch without a run first. */
  private findLaunch(run: ExternalRun): Launch | undefined {
    const open = this.launches.filter(l => l.at - run.createdAt < LAUNCH_AFTER_MS && run.createdAt <= l.until)
    const prompt = squash(run.steps.find(s => s.role === 'user')?.text ?? '').slice(0, 60)
    const exact = prompt.length >= 12 ? open.filter(l => squash(l.command).includes(prompt)) : []
    const launch = (exact.length ? exact : open).sort((a, b) => a.runs - b.runs || a.at - b.at)[0]
    if (launch) launch.runs++
    return launch
  }

  private attach(run: ExternalRun): Attached | null {
    // opencode names a session only after its first reply: use the prompt until then
    const prompt = run.steps.find(s => s.role === 'user')?.text
    const title = (/^New session\b/.test(run.title) && prompt ? prompt : run.title).replace(/\s+/g, ' ').trim() || 'agent'
    const unique = `${title.slice(0, NAME_MAX).trim()} ·${run.id.slice(-4)}`
    const base = {
      finished: false, model: run.model, tokens: 0, steps: new Map<string, string>(),
      startedAt: run.createdAt, updatedAt: run.updatedAt,
    }
    const parentRun = run.parentId ? this.attached.get(run.parentId) : undefined
    if (parentRun) {
      return { ...base, sessionId: parentRun.sessionId, name: unique, parent: parentRun.ownTab ? ORCHESTRATOR_NAME : parentRun.name, ownTab: false }
    }
    // Its parent run is still waiting to be placed
    if (run.parentId && this.now() - run.createdAt < LINK_GRACE_MS) return null
    const launch = this.findLaunch(run)
    if (launch) return { ...base, sessionId: launch.sessionId, name: unique, parent: launch.agent, ownTab: false }
    if (this.now() - run.createdAt < LINK_GRACE_MS) return null
    return { ...base, sessionId: run.id, name: title.slice(0, NAME_MAX), parent: null, ownTab: true }
  }

  private agentName(a: Attached): string {
    return a.ownTab ? ORCHESTRATOR_NAME : a.name
  }

  private emit(a: Attached, type: AgentEvent['type'], payload: Record<string, unknown>): void {
    const time = a.ownTab ? Math.max(0, (this.now() - a.startedAt) / 1000) : this.delegate.elapsed(a.sessionId)
    this.delegate.emit({ time, type, payload, sessionId: a.sessionId })
  }

  private spawn(a: Attached, task: string): void {
    const name = this.agentName(a)
    const model = a.model ? { model: a.model } : {}
    if (a.ownTab) {
      this.delegate.lifecycle('started', a.sessionId, a.name)
      this.emit(a, 'agent_spawn', { name, isMain: true, task, ...model })
    } else {
      this.emit(a, 'subagent_dispatch', { parent: a.parent, child: name, task })
      this.emit(a, 'agent_spawn', { name, parent: a.parent, task, ...model })
    }
  }

  private update(run: ExternalRun): void {
    let a = this.attached.get(run.id)
    const task = run.title.slice(0, TASK_MAX)
    if (!a) {
      const created = this.attach(run)
      if (!created) return
      a = created
      this.attached.set(run.id, a)
      this.spawn(a, task)
      for (const s of run.steps.slice(0, -CATCH_UP_STEPS)) a.steps.set(s.key, 'skipped')
    } else if (a.finished && !run.finished) {
      a.finished = false
      this.spawn(a, task)
    }
    a.updatedAt = run.updatedAt
    const agent = this.agentName(a)
    let changed = false

    if (run.model && run.model !== a.model) {
      a.model = run.model
      this.emit(a, 'model_detected', { agent, model: run.model })
    }
    for (const s of run.steps) {
      const before = a.steps.get(s.key)
      const state = s.kind === 'tool' ? s.status! : 'done'
      if (before === state || before === 'skipped') continue
      a.steps.set(s.key, state)
      changed = true
      if (s.kind === 'message') {
        this.emit(a, 'message', { agent, role: s.role, content: (s.text ?? '').slice(0, MESSAGE_MAX) })
        continue
      }
      const tool = s.tool ?? 'tool'
      if (!before) {
        const args = summarize(s.input)
        this.emit(a, 'tool_call_start', {
          agent, tool, toolUseId: s.key, args, preview: `${tool}: ${args}`.slice(0, PREVIEW_MAX),
        })
      }
      if (state !== 'running') {
        const result = (s.output ?? '').slice(0, RESULT_MAX)
        this.emit(a, 'tool_call_end', {
          agent, tool, toolUseId: s.key, result, tokenCost: 0,
          ...(state === 'error' ? { isError: true, errorMessage: result } : {}),
        })
      }
    }
    if (run.tokens && run.tokens !== a.tokens) {
      a.tokens = run.tokens
      this.emit(a, 'context_update', {
        agent, tokens: run.tokens, isAuthoritative: true,
        breakdown: { systemPrompt: 0, userMessages: run.tokens, toolResults: 0, reasoning: 0, subagentResults: 0 },
      })
    }
    if (changed && !a.ownTab) this.delegate.touch(a.sessionId)

    if (run.finished && !a.finished) {
      this.finish(a, [...run.steps].reverse().find(s => s.kind === 'message' && s.role === 'assistant')?.text ?? '')
    }
  }

  private finish(a: Attached, summary: string): void {
    a.finished = true
    const name = this.agentName(a)
    if (!a.ownTab) this.emit(a, 'subagent_return', { child: name, parent: a.parent, summary: summary.slice(0, ARGS_MAX) })
    this.emit(a, 'agent_complete', { name })
    if (a.ownTab) this.delegate.lifecycle('ended', a.sessionId, a.name)
  }
}

// ─── opencode ──────────────────────────────────────────────────────────────

interface Row { [column: string]: unknown }
interface Db { prepare(sql: string): { all(...params: unknown[]): Row[] }; close(): void }

/** Reads opencode's SQLite store. Needs Node 22+ (node:sqlite); absent otherwise. */
export class OpencodeSource implements ExternalSource {
  private db: Db | null = null
  private cache = new Map<string, { seen: number; messages: Map<string, OpencodeMessage>; steps: Map<string, ExternalStep> }>()

  constructor(private readonly file = path.join(
    process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'opencode.db',
  )) {}

  private open(): Db | null {
    if (this.db) return this.db
    if (!fs.existsSync(this.file)) return null
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string, o: object) => Db }
    this.db = new DatabaseSync(this.file, { readOnly: true })
    return this.db
  }

  read(since: number): ExternalRun[] {
    const db = this.open()
    if (!db) return []
    const rows = db.prepare(
      `SELECT s.id, s.parent_id, s.title, s.model, s.time_created,
              max(s.time_updated, coalesce((SELECT max(p.time_updated) FROM part p WHERE p.session_id = s.id), 0),
                  coalesce((SELECT max(m.time_updated) FROM message m WHERE m.session_id = s.id), 0)) AS updated
       FROM session s WHERE s.time_updated > ? ORDER BY s.time_created`,
    ).all(since - 6 * 3600_000).filter(r => Number(r.updated) > since)
    const listed = new Set(rows.map(r => String(r.id)))
    for (const id of this.cache.keys()) if (!listed.has(id)) this.cache.delete(id)
    return rows.map(r => this.run(db, r))
  }

  private run(db: Db, r: Row): ExternalRun {
    const id = String(r.id)
    let c = this.cache.get(id)
    if (!c) this.cache.set(id, c = { seen: 0, messages: new Map(), steps: new Map() })
    // Only rows written since the last poll. `>=`: the newest write can share its
    // millisecond with a later one.
    for (const m of db.prepare('SELECT id, data FROM message WHERE session_id = ? AND time_updated >= ? ORDER BY time_created, id').all(id, c.seen)) {
      const { role, modelID, finish, time, tokens } = JSON.parse(String(m.data)) as OpencodeMessage
      c.messages.set(String(m.id), { role, modelID, finish, time, tokens })
    }
    for (const p of db.prepare('SELECT id, message_id, data FROM part WHERE session_id = ? AND time_updated >= ? ORDER BY time_created, id').all(id, c.seen)) {
      const step = opencodeStep(String(p.id), c.messages.get(String(p.message_id))?.role, JSON.parse(String(p.data)) as OpencodePart)
      if (step) c.steps.set(step.key, step)
    }
    c.seen = Number(r.updated)
    const messages = [...c.messages.values()]
    const steps = [...c.steps.values()]
    const last = messages.at(-1)
    const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant')
    const t = lastAssistant?.tokens
    let model = lastAssistant?.modelID ?? null
    if (!model && r.model) { try { model = (JSON.parse(String(r.model)) as { id?: string }).id ?? null } catch { /* older schema */ } }
    const run: ExternalRun = {
      id, parentId: r.parent_id ? String(r.parent_id) : null, title: String(r.title ?? ''), model,
      createdAt: Number(r.time_created), updatedAt: Number(r.updated),
      finished: last?.role === 'assistant' && !!last.time?.completed && last.finish !== 'tool-calls',
      tokens: t ? (t.input ?? 0) + (t.output ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0) : 0,
      steps,
    }
    return run
  }

  dispose(): void { this.db?.close(); this.db = null }
}

interface OpencodeMessage {
  role?: string; modelID?: string; finish?: string
  time?: { completed?: number }
  tokens?: { input?: number; output?: number; cache?: { read?: number; write?: number } }
}
interface OpencodePart {
  type?: string; text?: string; tool?: string; time?: { end?: number }
  state?: { status?: string; input?: Record<string, unknown>; output?: unknown; error?: unknown }
}

export function opencodeStep(key: string, role: string | undefined, p: OpencodePart): ExternalStep | null {
  if (p.type === 'text' || p.type === 'reasoning') {
    // Assistant text streams in; `time.end` marks it as final.
    if (!p.text?.trim() || (role === 'assistant' && !p.time?.end)) return null
    return { key, kind: 'message', role: p.type === 'reasoning' ? 'thinking' : role === 'user' ? 'user' : 'assistant', text: p.text.slice(0, MESSAGE_MAX) }
  }
  if (p.type === 'tool' && p.state && p.state.status !== 'pending') {
    const status = p.state.status === 'completed' ? 'done' : p.state.status === 'error' ? 'error' : 'running'
    return { key, kind: 'tool', tool: p.tool, input: p.state.input, status, output: str(p.state.output ?? p.state.error).slice(0, RESULT_MAX) }
  }
  return null
}

// ─── Antigravity CLI (agy) ─────────────────────────────────────────────────

interface AgyRecord {
  step_index?: number; type?: string; source?: string; status?: string; created_at?: string
  model?: string; content?: unknown; thinking?: unknown; input_tokens?: number; output_tokens?: number
  tool_calls?: { name?: string; args?: Record<string, unknown> }[]
}

/** Reads ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl. */
export class AgySource implements ExternalSource {
  private cache = new Map<string, { version: string; run: AgyRun | null }>()
  /** Sub-agent id → who started it and with what task, from the parent's transcript. */
  private parents = new Map<string, { parentId: string; title: string }>()

  constructor(private readonly brain = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')) {}

  read(since: number): ExternalRun[] {
    let ids: string[]
    try { ids = fs.readdirSync(this.brain) } catch { return [] }
    const runs: AgyRun[] = []
    for (const id of ids) {
      const file = path.join(this.brain, id, '.system_generated', 'logs', 'transcript_full.jsonl')
      let st: fs.Stats
      try { st = fs.statSync(file) } catch { continue }
      if (st.mtimeMs < since) { this.cache.delete(id); continue }
      const version = `${st.size}:${st.mtimeMs}`
      let hit = this.cache.get(id)
      if (hit?.version !== version) {
        hit = { version, run: parseAgy(id, fs.readFileSync(file, 'utf-8'), st.mtimeMs) }
        this.cache.set(id, hit)
        for (const c of hit.run?.children ?? []) this.parents.set(c.id, { parentId: id, title: c.title })
      }
      if (hit?.run) runs.push(hit.run)
    }
    for (const run of runs) {
      const p = this.parents.get(run.id)
      if (p) { run.parentId = p.parentId; run.title = p.title || run.title }
    }
    const depth = (id: string, n = 0): number => {
      const p = this.parents.get(id)
      return p && n < 20 ? depth(p.parentId, n + 1) : n
    }
    return runs.sort((a, b) => depth(a.id) - depth(b.id) || a.createdAt - b.createdAt)
  }

  dispose(): void { this.cache.clear(); this.parents.clear() }
}

export interface AgyRun extends ExternalRun { children: { id: string; title: string }[] }

export function parseAgy(id: string, text: string, mtimeMs: number): AgyRun | null {
  const records: AgyRecord[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { records.push(JSON.parse(line) as AgyRecord) } catch { /* line still being written */ }
  }
  if (!records.length) return null
  const steps: ExternalStep[] = []
  const children: AgyRun['children'] = []
  let title = ''
  let model: string | null = null
  let tokens = 0
  let open: ExternalStep[] = []
  let finished = false
  records.forEach((r, i) => {
    const key = `${id}:${r.step_index ?? i}`
    const content = str(r.content)
    if (r.type === 'USER_INPUT') {
      const request = (/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content)?.[1] ?? content).trim()
      title ||= request.split('\n')[0]
      steps.push({ key, kind: 'message', role: 'user', text: request })
      finished = false
    } else if (r.type === 'PLANNER_RESPONSE') {
      model = r.model ?? model
      if (r.input_tokens) tokens = r.input_tokens + (r.output_tokens ?? 0)
      for (const s of open) s.status = 'done'
      open = (r.tool_calls ?? []).map((c, n) => ({ key: `${key}:${n}`, kind: 'tool', tool: c.name, input: c.args, status: 'running' }))
      if (content.trim()) steps.push({ key, kind: 'message', role: 'assistant', text: content })
      steps.push(...open)
      finished = open.length === 0 || r.status === 'CANCELED'
    } else if (r.source === 'MODEL' && r.status !== 'RUNNING' && open.length) {
      // The result of the oldest call still open.
      const s = open.shift()!
      s.status = r.status === 'ERROR' ? 'error' : 'done'
      s.output = content.slice(0, RESULT_MAX)
      if (s.tool === 'invoke_subagent') {
        const task = str(s.input?.Role) || str(s.input?.Prompt).trim().split('\n')[0]
        for (const m of content.matchAll(/"conversationId":\s*"([^"]+)"/g)) children.push({ id: m[1], title: task })
      }
    }
  })
  return {
    id, parentId: null, title: title || 'agy', model, tokens, finished, steps, children,
    createdAt: Date.parse(records[0].created_at ?? '') || mtimeMs, updatedAt: mtimeMs,
  }
}
