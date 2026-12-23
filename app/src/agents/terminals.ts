/**
 * Agents this app starts itself, each in a terminal of its own. Being the one
 * that holds the terminal is what makes it possible to type to them.
 */
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { IPty } from 'node-pty'
import { JobQueue, type QueuedJob } from './job-queue'

const MAX_OUTPUT = 400_000
const POLL_MS = 1000
const ENTER_DELAY_MS = 200
const KEY_DELAY_MS = 40

export type AgentActivity = 'starting' | 'idle' | 'busy' | 'waiting' | 'exited'

export interface OwnAgent {
  id: string
  title: string
  cwd: string
  model?: string
  activity: AgentActivity
  queue: readonly QueuedJob[]
}

interface Entry {
  id: string
  title: string
  cwd: string
  model?: string
  pty: IPty
  activity: AgentActivity
  output: string
  readers: Set<(chunk: string) => void>
  typing: Promise<void>
  queue: JobQueue
}

/** The package loses the execute bit of its helper when install scripts are off */
function allowHelper() {
  if (process.platform !== 'darwin') return
  const root = path.dirname(require.resolve('node-pty/package.json'))
  const helper = path.join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  try { if (!(fs.statSync(helper).mode & 0o100)) fs.chmodSync(helper, 0o755) } catch { /* built from source */ }
}

/** The agent must not take itself for part of the session that started this app */
export function agentEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] =>
    e[1] !== undefined && !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_|AGENT_FLOW_)/.test(e[0])))
}

/** Said before a pasted job: pasted text alone does not read as the user's own request */
const JOB_INTRO = 'Bu görevi sana ekrandan verdim, yap: '

// eslint-disable-next-line no-control-regex
const printable = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')

/** Text as typed: one write per line, each ending in Ctrl+J, which starts a new line without sending */
export function asKeys(text: string): string[] {
  const lines = printable(text).replace(/\t/g, '  ').trim().split('\n')
  return lines.map((line, i) => i < lines.length - 1 ? `${line}\n` : line)
}

/** Text as a paste: line breaks stay in the message and nothing in it acts as a key press */
export function asPaste(text: string): string {
  return `\u001b[200~${printable(text)}\u001b[201~`
}

/** What Claude Code itself says each session is doing */
export function readActivities(dir = path.join(os.homedir(), '.claude', 'sessions')): Map<string, string> {
  const found = new Map<string, string>()
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f)) } catch { return found }
  for (const file of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
      if (typeof s.sessionId === 'string' && typeof s.status === 'string') found.set(s.sessionId, s.status)
    } catch { /* being written */ }
  }
  return found
}

const size = (n: number, max: number) => Math.min(max, Math.max(2, Math.floor(n) || 2))

export class Terminals {
  private agents = new Map<string, Entry>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly command = 'claude') {}

  list(): OwnAgent[] {
    return [...this.agents.values()].map(({ id, title, cwd, model, activity, queue, pty }) =>
      ({ id, title, cwd, model, activity, queue: queue.waiting, cols: pty.cols, rows: pty.rows }))
  }

  /** `cols`: as wide as it will be shown, as a later resize repeats what is already printed */
  start({ cwd, title, model, cols }: { cwd: string; title: string; model?: string; cols?: number }): string {
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Klasör bulunamadı')
    if (model && !/^[A-Za-z0-9._[\]-]+$/.test(model)) throw new Error('Model adı geçersiz')
    // eslint-disable-next-line no-control-regex
    const name = title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/^[-\s]+/, '').trim().slice(0, 60)
    if (!name) throw new Error('Ad gerekli')
    const id = randomUUID()
    const args = ['--session-id', id, '--name', name, ...(model ? ['--model', model] : [])]
    // Loaded here so that the viewer still works where the native module does not
    const { spawn } = require('node-pty') as typeof import('node-pty')
    allowHelper()
    const windows = process.platform === 'win32'
    const pty = spawn(windows ? 'cmd.exe' : this.command, windows ? ['/c', this.command, ...args] : args, {
      name: 'xterm-256color', cols: size(cols ?? 100, 500), rows: 30, cwd, env: agentEnv(process.env),
    })
    const entry: Entry = {
      id, title: name, cwd, model, pty, activity: 'starting', output: '', readers: new Set(), typing: Promise.resolve(),
      queue: new JobQueue(text => this.type(id, [JOB_INTRO, asPaste(text)])),
    }
    this.agents.set(id, entry)
    pty.onData(chunk => {
      entry.output = (entry.output + chunk).slice(-MAX_OUTPUT)
      for (const read of entry.readers) read(chunk)
    })
    pty.onExit(() => {
      entry.activity = 'exited'
      for (const read of entry.readers) read('\r\n[kapandı]\r\n')
    })
    this.timer ??= setInterval(() => this.poll(), POLL_MS)
    return id
  }

  /** Send now, whatever the agent is doing; `pasted` is what the text is about */
  send(id: string, text: string, pasted?: string) {
    this.live(id).queue.noteSent()
    this.type(id, [...asKeys(text), ...(pasted ? [' ', asPaste(pasted)] : [])])
  }

  /** Start on it if the agent is free, wait in line otherwise */
  give(id: string, job: Omit<QueuedJob, 'id'>): 'started' | 'queued' {
    const agent = this.live(id)
    if (agent.queue.waiting.length === 0 && agent.queue.isFree(agent.activity === 'idle')) {
      agent.queue.noteSent()
      this.type(id, [JOB_INTRO, asPaste(job.text)])
      return 'started'
    }
    agent.queue.add(job)
    return 'queued'
  }

  unqueue(id: string, jobId: string) { return this.live(id).queue.remove(jobId) }

  input(id: string, data: string) { this.live(id).pty.write(data) }

  resize(id: string, cols: number, rows: number) {
    this.live(id).pty.resize(size(cols, 500), size(rows, 200))
  }

  /** Everything still held, then what follows */
  read(id: string, onChunk: (chunk: string) => void): () => void {
    const agent = this.get(id)
    if (agent.output) onChunk(agent.output)
    agent.readers.add(onChunk)
    return () => { agent.readers.delete(onChunk) }
  }

  close(id: string) {
    const agent = this.get(id)
    if (agent.activity === 'exited') { this.agents.delete(id); return }
    agent.pty.kill()
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    for (const agent of this.agents.values()) if (agent.activity !== 'exited') agent.pty.kill()
  }

  private get(id: string): Entry {
    const agent = this.agents.get(id)
    if (!agent) throw new Error('Ajan bulunamadı')
    return agent
  }

  private live(id: string): Entry {
    const agent = this.get(id)
    if (agent.activity === 'exited') throw new Error('Ajan kapalı')
    return agent
  }

  /** Writes in order, one message at a time; Enter sent together with a paste is taken as part of it */
  private type(id: string, parts: string[]) {
    const agent = this.live(id)
    const write = async (data: string) => {
      if (agent.activity === 'exited') return
      agent.pty.write(data)
      await new Promise(done => setTimeout(done, KEY_DELAY_MS))
    }
    agent.typing = agent.typing.then(async () => {
      for (const part of parts) await write(part)
      await new Promise(done => setTimeout(done, ENTER_DELAY_MS))
      await write('\r')
    }).catch(() => {})
  }

  private poll() {
    const activities = readActivities()
    for (const agent of this.agents.values()) {
      if (agent.activity === 'exited') continue
      const said = activities.get(agent.id)
      if (said) agent.activity = said === 'idle' || said === 'busy' ? said : 'waiting'
      agent.queue.tick(agent.activity === 'idle')
    }
  }
}
