/**
 * Watches agents that run outside Claude Code: opencode (any model it routes to,
 * e.g. DeepSeek or Qwen) and the Antigravity CLI (`agy`, Gemini).
 *
 * Both are read-only sources. When a Claude agent starts one through its Bash
 * tool, the external agent is attached under that Claude agent in the same tab,
 * so a chain such as "Opus → DeepSeek → sub-agent" renders as one tree.
 * Otherwise it gets a tab of its own.
 */
import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { AgentEvent, AgentJob, SessionInfo } from './protocol'
import { HISTORY_MAX, HISTORY_RESULT_MAX } from './agent-history'
import {
  ACTIVE_SESSION_AGE_S, ARGS_MAX, MESSAGE_MAX, ORCHESTRATOR_NAME, PREVIEW_MAX, REPORT_MAX, RESULT_MAX, TASK_MAX,
} from './constants'
import { foldPathCase } from './fs-utils'
import type { ProcessTable } from './live-processes'

const POLL_MS = 1500
/** A launch is read from the transcript slightly before or after the run appears. */
const BACKGROUND_LAUNCH_MS = 60_000
const LAUNCH_END_SLACK_MS = 3_000
const LAUNCH_AFTER_MS = 8_000
/** Wait this long for a matching launch before giving a run its own tab. */
const LINK_GRACE_MS = 8_000
/** With no launch in sight, only this long for a late Bash event, then an own tab. */
const SOLO_GRACE_MS = 3_000
/** How often to ask which conversations a process still holds open. */
const PROBE_EVERY_MS = 5_000
/** A loaded machine takes seconds to answer */
const PROBE_TIMEOUT_MS = 10_000
/** Steps replayed when a run is first seen. */
const CATCH_UP_STEPS = 40
const NAME_MAX = 24

export type AgentClient = 'claude' | 'codex' | 'opencode' | 'agy'

export interface ExternalStep {
  key: string
  kind: 'message' | 'tool'
  role?: 'user' | 'assistant' | 'thinking'
  text?: string
  /** When it was written, epoch ms */
  at?: number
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
  /** true: a process holds the run open; false: it did and has exited; absent: unknown */
  live?: boolean
  cwd?: string
  client?: AgentClient
  /** An open program with nothing written yet */
  placeholder?: boolean
  /** A run may continue in the tab of a placeholder with the same slot */
  slot?: string
  /** Its real transcript exists now: drop the placeholder without ending the tab */
  handover?: boolean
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
  /** Held open by its process: neither a final reply nor silence ends it */
  live?: boolean
  cwd?: string
  client?: AgentClient
  /** The program's own id for the run; the tab id can be a placeholder's */
  runId?: string
  placeholder?: boolean
  slot?: string
  /** The placeholder of the open program that holds this run */
  holder?: string
  /** `updatedAt` when its program closed; newer work makes it unknown again */
  exitedAt?: number
  /** Already reported as waiting for the user */
  idle?: boolean
  /** State of the requests as last reported */
  requests?: string
  startedAt: number
  updatedAt: number
}

export interface ExternalAgentsDelegate {
  emit(event: AgentEvent): void
  lifecycle(type: 'started' | 'ended' | 'updated', sessionId: string, label: string): void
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
  /** Placeholder id → the run its open program went on to work in */
  private holders = new Map<string, Attached>()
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
    const seen = new Set<string>()
    const since = this.now() - ACTIVE_SESSION_AGE_S * 1000
    const runs: ExternalRun[] = []
    for (const source of this.sources) {
      try { runs.push(...source.read(since)) } catch { /* store locked or mid-write: next poll */ }
    }
    // Open programs first, so a run can be matched to the one holding it
    runs.sort((a, b) => Number(!!b.placeholder) - Number(!!a.placeholder))
    for (const run of runs) { seen.add(run.id); this.update(run) }
    // The program was closed
    for (const [slotId, a] of this.holders) {
      if (seen.has(slotId)) continue
      this.holders.delete(slotId)
      a.holder = undefined
      a.live = false
      a.exitedAt = a.updatedAt
      if (!a.finished) this.finish(a, '')
    }
    // A killed process never writes its end. Close it; new activity revives it.
    for (const [id, a] of this.attached) {
      if (a.holder) continue
      if (!seen.has(id)) a.live = false
      if (!a.finished && !a.live && (a.updatedAt < since || (a.placeholder && !seen.has(id)))) this.finish(a, 'no activity')
    }
  }

  /** The newest open program still waiting for a run like this one */
  private waiting(run: ExternalRun): [string, Attached] | undefined {
    if (!run.slot) return undefined
    return [...this.attached]
      .filter(([, a]) => a.placeholder && !a.finished && a.slot === run.slot && run.updatedAt >= a.startedAt)
      .sort(([, a], [, b]) => b.startedAt - a.startedAt)[0]
  }

  private hold(slotId: string, a: Attached): void {
    this.holders.set(slotId, a)
    a.holder = slotId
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

  private title(run: ExternalRun): string {
    // opencode names a session only after its first reply: use the prompt until then
    const prompt = run.steps.find(s => s.role === 'user')?.text
    return (/^New session\b/.test(run.title) && prompt ? prompt : run.title).replace(/\s+/g, ' ').trim() || 'agent'
  }

  private attach(run: ExternalRun): Attached | null {
    const title = this.title(run)
    const unique = `${title.slice(0, NAME_MAX).trim()} ·${run.id.slice(-4)}`
    const base = {
      finished: false, model: run.model, tokens: 0, steps: new Map<string, string>(),
      startedAt: run.createdAt, updatedAt: run.updatedAt,
      cwd: run.cwd, client: run.client, placeholder: run.placeholder, slot: run.slot,
      runId: run.placeholder ? undefined : run.id,
    }
    if (run.placeholder) return { ...base, sessionId: run.id, name: title.slice(0, NAME_MAX).trim(), parent: null, ownTab: true }
    const parentRun = run.parentId ? this.attached.get(run.parentId) : undefined
    if (parentRun) {
      return { ...base, sessionId: parentRun.sessionId, name: unique, parent: parentRun.ownTab ? ORCHESTRATOR_NAME : parentRun.name, ownTab: false }
    }
    // Its parent run is still waiting to be placed
    if (run.parentId && this.now() - run.createdAt < LINK_GRACE_MS) return null
    const launch = this.findLaunch(run)
    if (launch) return { ...base, sessionId: launch.sessionId, name: unique, parent: launch.agent, ownTab: false }
    const open = this.waiting(run)
    if (open) {
      const [slotId, a] = open
      this.attached.delete(slotId)
      this.hold(slotId, a)
      return a
    }
    if (this.now() - run.createdAt < SOLO_GRACE_MS) return null
    return { ...base, sessionId: run.id, name: title.slice(0, NAME_MAX), parent: null, ownTab: true }
  }

  private agentName(a: Attached): string {
    return a.ownTab ? ORCHESTRATOR_NAME : a.name
  }

  private emit(a: Attached, type: AgentEvent['type'], payload: Record<string, unknown>): void {
    // Sub-agents of a run with its own tab share that tab's clock
    const root = a.ownTab ? a : [...this.attached.values()].find(x => x.ownTab && x.sessionId === a.sessionId)
    const time = root ? Math.max(0, (this.now() - root.startedAt) / 1000) : this.delegate.elapsed(a.sessionId)
    this.delegate.emit({ time, type, payload, sessionId: a.sessionId })
  }

  private spawn(a: Attached, task: string): void {
    const name = this.agentName(a)
    const model = { ...(a.model ? { model: a.model } : {}), ...(a.cwd ? { cwd: a.cwd } : {}), ...(a.client ? { client: a.client } : {}), ...(a.runId ? { runId: a.runId } : {}) }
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
    if (run.handover) {
      if (a?.placeholder) this.attached.delete(run.id)
      return
    }
    if (run.placeholder) {
      if (this.holders.has(run.id)) return
      // Already working in a run that was seen before the program was
      const working = !a && run.slot
        ? [...this.attached.values()].find(x => x.ownTab && !x.holder && !x.placeholder && x.slot === run.slot && x.updatedAt >= run.createdAt)
        : undefined
      if (working) return this.hold(run.id, working)
    }
    const task = run.title.slice(0, TASK_MAX)
    let joined = false
    if (!a) {
      const created = this.attach(run)
      if (!created) return
      a = created
      joined = true
      this.attached.set(run.id, a)
      if (!a.holder) this.spawn(a, task)
      else {
        // Same tab as the open program: only say which run it turned out to be
        a.runId = run.id
        this.emit(a, 'agent_spawn', { name: this.agentName(a), isMain: true, task, runId: run.id })
      }
      for (const s of run.steps.slice(0, -CATCH_UP_STEPS)) a.steps.set(s.key, 'skipped')
    } else if (a.ownTab && !a.holder && !run.placeholder && run.updatedAt > a.updatedAt) {
      // A resumed run already has its tab: the empty one of its program goes away
      const open = this.waiting(run)
      if (open) {
        this.finish(open[1], '')
        this.attached.delete(open[0])
        this.hold(open[0], a)
      }
    }
    // A placeholder says nothing about a run that already has content
    if (!run.placeholder || a.placeholder) {
      a.placeholder = run.placeholder
      const name = this.title(run).slice(0, NAME_MAX).trim()
      if (a.ownTab && name !== a.name) {
        a.name = name
        this.delegate.lifecycle('updated', a.sessionId, name)
      }
    }
    // Only a tab of its own follows its process; launched runs end with their reply
    const live = !a.ownTab ? undefined : a.holder ? true : a.exitedAt === run.updatedAt ? false : run.live
    const done = run.finished || live === false
    a.live = live === true
    if (a.finished && (!done || a.live)) {
      a.finished = false
      this.spawn(a, task)
    }
    a.updatedAt = joined ? run.updatedAt : Math.max(a.updatedAt, run.updatedAt)
    if (run.cwd && run.cwd !== a.cwd) {
      a.cwd = run.cwd
      this.emit(a, 'agent_cwd', { agent: this.agentName(a), cwd: run.cwd })
    }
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
    if (a.ownTab) {
      const requests = runRequests(run)
      const state = `${requests.length}:${done}`
      // Only the newest two can have changed since the last time
      if (requests.length && (changed || state !== a.requests)) {
        this.emit(a, 'agent_history', { jobs: joined ? requests : requests.slice(-2) })
      }
      a.requests = state
    }

    if (!done) a.idle = false
    else if (a.live) {
      if (changed || !a.idle) this.emit(a, 'agent_idle', { name: agent, waiting: true })
      a.idle = true
    } else if (!a.finished) {
      this.finish(a, [...run.steps].reverse().find(s => s.kind === 'message' && s.role === 'assistant')?.text ?? '')
    }
  }

  private finish(a: Attached, summary: string): void {
    a.finished = true
    a.idle = false
    const name = this.agentName(a)
    if (!a.ownTab) this.emit(a, 'subagent_return', { child: name, parent: a.parent, summary: summary.slice(0, REPORT_MAX) })
    this.emit(a, 'agent_complete', { name })
    if (a.ownTab) this.delegate.lifecycle('ended', a.sessionId, a.name)
  }
}

/** What the user asked in a run, each with the last answer given to it */
export function runRequests(run: ExternalRun): AgentJob[] {
  const requests: AgentJob[] = []
  for (const s of run.steps) {
    if (s.kind !== 'message' || !s.text) continue
    const last = requests.at(-1)
    if (s.role === 'user') {
      const start = s.at ?? last?.start ?? run.createdAt
      if (last) { last.status = 'done'; last.end ??= start }
      requests.push({ id: s.key, kind: 'request', name: run.title, status: 'running', start, task: s.text.slice(0, HISTORY_RESULT_MAX) })
    } else if (s.role === 'assistant' && last) {
      last.summary = s.text.slice(0, HISTORY_RESULT_MAX)
      last.end = s.at
    }
  }
  const last = requests.at(-1)
  if (last && run.finished) { last.status = 'done'; last.end ??= run.updatedAt }
  else if (last) delete last.end
  return requests.slice(-HISTORY_MAX)
}

function placeholder(id: string, client: AgentClient, at: number, cwd: string, slot?: string, title: string = client): ExternalRun {
  return {
    id, title, client, cwd, slot, parentId: null, model: null, createdAt: at, updatedAt: at,
    finished: true, live: true, placeholder: true, tokens: 0, steps: [],
  }
}

// ─── Claude Code ───────────────────────────────────────────────────────────

/** A process that exists, whether or not we may signal it */
function running(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Interactive Claude Code sessions of the workspace that have no transcript yet.
 *  Reads only `sessions/<pid>.json`; the key files beside them are never opened. */
export class ClaudeIdleSource implements ExternalSource {
  constructor(
    private readonly workspace: string,
    private readonly home = path.join(os.homedir(), '.claude'),
    private readonly alive: (pid: number) => boolean = running,
    private readonly platform: string = process.platform,
  ) {}

  read(): ExternalRun[] {
    if (this.platform === 'win32') return []
    const encode = (dir: string) => {
      try { dir = fs.realpathSync(dir) } catch { /* gone */ }
      return foldPathCase(dir.replace(/[^a-zA-Z0-9]/g, '-'))
    }
    const scope = encode(this.workspace)
    const sessions = path.join(this.home, 'sessions')
    const projects = path.join(this.home, 'projects')
    let files: string[]
    let dirs: string[] = []
    try { files = fs.readdirSync(sessions) } catch { return [] }
    try { dirs = fs.readdirSync(projects) } catch { /* nothing written yet */ }
    return files.filter(f => /^\d+\.json$/.test(f)).flatMap(f => {
      let s: { pid?: number; sessionId?: string; cwd?: string; name?: string; kind?: string; entrypoint?: string; startedAt?: number }
      try { s = JSON.parse(fs.readFileSync(path.join(sessions, f), 'utf-8')) } catch { return [] }
      if (s.kind !== 'interactive' || s.entrypoint?.startsWith('sdk') || !s.pid || !s.cwd || !/^[\w-]+$/.test(s.sessionId ?? '')) return []
      const folder = encode(s.cwd)
      if ((folder !== scope && !folder.startsWith(scope + '-')) || !this.alive(s.pid)) return []
      const run = placeholder(s.sessionId!, 'claude', s.startedAt ?? Date.now(), s.cwd, undefined, s.name || 'Claude')
      const written = dirs.some(d => fs.existsSync(path.join(projects, d, `${s.sessionId}.jsonl`)))
      return [written ? { ...run, placeholder: false, handover: true } : run]
    })
  }

  dispose(): void {}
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
  ), private readonly processes?: ProcessTable) {}

  private open(): Db | null {
    if (this.db) return this.db
    if (!fs.existsSync(this.file)) return null
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string, o: object) => Db }
    this.db = new DatabaseSync(this.file, { readOnly: true })
    return this.db
  }

  read(since: number): ExternalRun[] {
    const open: ExternalRun[] = (this.processes?.list('opencode') ?? []).map(p =>
      placeholder(`opencode-pid-${p.pid}`, 'opencode', p.startedAt, p.cwd, `opencode:${p.cwd}`))
    // A locked store must not look like the programs closing
    try { return [...open, ...this.stored(since)] } catch { return open }
  }

  private stored(since: number): ExternalRun[] {
    const db = this.open()
    if (!db) return []
    // A session used in a program that is still open stays, however long it has been quiet
    const programs = this.processes?.list('opencode') ?? []
    const held = (r: Row) => !r.parent_id && programs.some(p => p.cwd === r.directory && Number(r.updated) >= p.startedAt)
    const rows = db.prepare(
      `SELECT s.id, s.parent_id, s.directory, s.title, s.model, s.time_created,
              max(s.time_updated, coalesce((SELECT max(p.time_updated) FROM part p WHERE p.session_id = s.id), 0),
                  coalesce((SELECT max(m.time_updated) FROM message m WHERE m.session_id = s.id), 0)) AS updated
       FROM session s WHERE s.time_updated > ? ORDER BY s.time_created`,
    ).all(Math.min(since - 6 * 3600_000, ...programs.map(p => p.startedAt))).filter(r => Number(r.updated) > since || held(r))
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
    for (const p of db.prepare('SELECT id, message_id, time_created, data FROM part WHERE session_id = ? AND time_updated >= ? ORDER BY time_created, id').all(id, c.seen)) {
      const step = opencodeStep(String(p.id), c.messages.get(String(p.message_id))?.role, JSON.parse(String(p.data)) as OpencodePart)
      if (step) c.steps.set(step.key, { ...step, at: Number(p.time_created) || undefined })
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
      client: 'opencode',
      cwd: r.directory ? String(r.directory) : undefined,
      slot: r.directory && !r.parent_id ? `opencode:${String(r.directory)}` : undefined,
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

/** Those of the given files that some process has open; null when that cannot be told. */
export type OpenFileProbe = (files: string[]) => Promise<Set<string> | null>

export const lsofProbe: OpenFileProbe = files => new Promise(resolve => {
  execFile('lsof', ['-w', '-Fn', '--', ...files], { timeout: PROBE_TIMEOUT_MS }, (error, stdout, stderr) => {
    // lsof exits 1 when any named file is not open, which is a normal answer
    if (error && !(error.code === 1 && !stderr)) return resolve(null)
    resolve(new Set(stdout.split('\n').filter(l => l.startsWith('n')).map(l => l.slice(1))))
  })
})

/** The terminal CLI, the desktop app and the IDE: same layout under ~/.gemini. */
const AGY_BRAINS = ['antigravity-cli', 'antigravity', 'antigravity-ide']
  .map(app => path.join(os.homedir(), '.gemini', app, 'brain'))

const TERMINAL_APP = 'antigravity-cli/'

/** <app>/presence/<id>.lock: survives a symlinked home, unlike the whole path */
const lockKey = (file: string) => file.split(path.sep).slice(-3).join('/')

/** Reads <brain>/<id>/.system_generated/logs/transcript_full.jsonl of every Antigravity app. */
export class AgySource implements ExternalSource {
  private cache = new Map<string, { version: string; run: AgyRun | null }>()
  /** Sub-agent → who started it and with what task, from the parent's transcript. Keyed per brain. */
  private parents = new Map<string, { parentId: string; title: string }>()
  /** Transcripts seen moving: only these may stay once they are older than the cut-off */
  private active = new Set<string>()
  /* A running agy holds presence/<id>.lock open. The file itself outlives the
   * process, so only an open handle counts. An app without that folder never
   * reports anything open. */
  private open = new Set<string>()
  /** Lock files the last answer covered */
  private probed = new Set<string>()
  /** Conversations whose process exited, with the transcript version seen then */
  private closed = new Map<string, string>()
  private probing = false
  private probedAt = 0

  constructor(
    private readonly brains: string | string[] = AGY_BRAINS,
    private readonly probe: OpenFileProbe = lsofProbe,
    private readonly now: () => number = Date.now,
    private readonly processes?: ProcessTable,
  ) {}

  /** Folder per conversation, for those no open terminal tells us about */
  private folders(brain: string): Map<string, string> {
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(brain, '..', 'cache', 'last_conversations.json'), 'utf-8')) as Record<string, unknown>
      return new Map(Object.entries(saved).map(([folder, id]) => [String(id), folder]))
    } catch { return new Map() }
  }

  private transcript(brain: string, id: string): string {
    return path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl')
  }

  private version(file: string): string {
    try { const st = fs.statSync(file); return `${st.size}:${st.mtimeMs}` } catch { return '' }
  }

  /** Ask in the background which locks are held; returns the locks not answered for yet. */
  private refreshOpen(brains: string[]): Set<string> {
    const locks: string[] = []
    for (const brain of brains) {
      const dir = path.join(brain, '..', 'presence')
      try {
        for (const f of fs.readdirSync(dir)) if (f.endsWith('.lock')) locks.push(path.join(dir, f))
      } catch { /* no presence store */ }
    }
    const unknown = locks.filter(f => !this.probed.has(lockKey(f)))
    if (locks.length && !this.probing && (unknown.length || this.now() - this.probedAt >= PROBE_EVERY_MS)) {
      this.probing = true
      void this.probe(locks).catch(() => null).then(found => {
        this.probing = false
        this.probedAt = this.now()
        this.probed = new Set(locks.map(lockKey))
        // No answer: what was last known stands
        if (!found) return
        const open = new Set([...found].map(lockKey))
        for (const lock of locks) {
          const key = lockKey(lock)
          if (open.has(key)) this.closed.delete(key)
          else if (this.open.has(key)) {
            const brain = path.join(path.dirname(path.dirname(lock)), 'brain')
            this.closed.set(key, this.version(this.transcript(brain, path.basename(lock, '.lock'))))
          }
        }
        this.open = open
      })
    }
    return new Set(unknown.map(lockKey))
  }

  read(since: number): ExternalRun[] {
    const brains = [this.brains].flat()
    const pending = this.refreshOpen(brains)
    const found = new Map<string, AgyRun>()
    const terminals = this.processes?.list('agy') ?? []
    const held = new Map(terminals.flatMap(p => p.conversations.map(id => [id, p] as const)))
    for (const brain of brains) {
      let ids: string[]
      try { ids = fs.readdirSync(brain) } catch { continue }
      const runs: AgyRun[] = []
      const folders = this.folders(brain)
      for (const id of ids) {
        const key = lockKey(path.join(brain, '..', 'presence', `${id}.lock`))
        // A moment later it is known whether it is held open
        if (pending.has(key)) continue
        const file = this.transcript(brain, id)
        const open = this.open.has(key) || (held.has(id) && key.startsWith(TERMINAL_APP))
        let st: fs.Stats
        try { st = fs.statSync(file) } catch { continue }
        const version = `${st.size}:${st.mtimeMs}`
        // Written to again since the exit: the old verdict no longer applies
        if (this.closed.has(key) && this.closed.get(key) !== version) this.closed.delete(key)
        // An agy left open in a terminal is listed however long it has been quiet.
        // The apps may hold old conversations open, so there only recent ones are.
        if (st.mtimeMs >= since || (open && key.startsWith(TERMINAL_APP))) this.active.add(file)
        else if (!this.active.has(file) || (!open && !this.closed.has(key))) { this.cache.delete(file); continue }
        let hit = this.cache.get(file)
        if (hit?.version !== version) {
          hit = { version, run: parseAgy(id, fs.readFileSync(file, 'utf-8'), st.mtimeMs) }
          this.cache.set(file, hit)
          for (const c of hit.run?.children ?? []) this.parents.set(`${brain}\n${c.id}`, { parentId: id, title: c.title })
        }
        const cwd = held.get(id)?.cwd || folders.get(id)
        if (hit?.run) runs.push({ ...hit.run, client: 'agy', cwd, live: open ? true : this.closed.has(key) ? false : undefined })
      }
      for (const run of runs) {
        const p = this.parents.get(`${brain}\n${run.id}`)
        if (p) { run.parentId = p.parentId; run.title = p.title || run.title }
        // A conversation copied between apps: the copy written last is the one in use
        if (run.updatedAt > (found.get(run.id)?.updatedAt ?? -Infinity)) found.set(run.id, run)
      }
    }
    const depth = (id: string, n = 0): number => {
      const parent = found.get(id)?.parentId
      return parent && n < 20 ? depth(parent, n + 1) : n
    }
    const empty = terminals.filter(p => !p.conversations.some(id => found.has(id))).flatMap(p =>
      p.conversations.map(id => placeholder(id, 'agy', p.startedAt, p.cwd)))
    return [...empty, ...[...found.values()].sort((a, b) => depth(a.id) - depth(b.id) || a.createdAt - b.createdAt)]
  }

  dispose(): void { this.cache.clear(); this.parents.clear() }
}

export interface AgyRun extends ExternalRun { children: { id: string; title: string }[] }

/** Voice turns wrap the words in instructions and a transcript: keep what the user said. */
function spokenWords(request: string): string {
  const text = request.replace(/<voice_instructions>[\s\S]*?<\/voice_instructions>/g, '').trim()
  const typed = text.replace(/<talker_agent_context>[\s\S]*?<\/talker_agent_context>/g, '').trim()
  return typed || [...text.matchAll(/\buser: "(.*)"/g)].map(m => m[1]).join(' ') || text
}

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
    const at = Date.parse(r.created_at ?? '') || undefined
    if (r.type === 'USER_INPUT') {
      const request = spokenWords((/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content)?.[1] ?? content).trim())
      title ||= request.split('\n')[0]
      steps.push({ key, kind: 'message', role: 'user', text: request, at })
      finished = false
    } else if (r.type === 'PLANNER_RESPONSE') {
      model = r.model ?? model
      if (r.input_tokens) tokens = r.input_tokens + (r.output_tokens ?? 0)
      for (const s of open) s.status = 'done'
      open = (r.tool_calls ?? []).map((c, n) => ({ key: `${key}:${n}`, kind: 'tool', tool: c.name, input: c.args, status: 'running' }))
      if (content.trim()) steps.push({ key, kind: 'message', role: 'assistant', text: content, at })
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
