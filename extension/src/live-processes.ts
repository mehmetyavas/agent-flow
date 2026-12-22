/**
 * Which interactive `agy` and `opencode` programs are open right now, so they
 * show up before their first message and stay alive until they are closed.
 * Reads the process table only; nothing is sent to the processes.
 */
import { execFile } from 'child_process'

const SCAN_EVERY_MS = 5_000
const SCAN_TIMEOUT_MS = 10_000
/** After this many failed scans in a row the last answer is too old to trust */
const MAX_FAILURES = 6

export interface LiveProcess {
  pid: number
  kind: 'agy' | 'opencode'
  cwd: string
  startedAt: number
  /** agy conversation ids whose lock the process holds open */
  conversations: string[]
}

export type ProcessScan = () => Promise<LiveProcess[] | null>

/** Arguments that make a run something other than a terminal session */
const NOT_INTERACTIVE = {
  agy: new Set(['-p', '--print', '--prompt', '--help', '--version', 'help', 'update', 'install', 'models', 'plugin', 'changelog']),
  opencode: new Set([
    'run', 'serve', 'web', 'acp', 'attach', 'auth', 'providers', 'models', 'upgrade', 'uninstall', 'agent', 'mcp', 'stats',
    'export', 'import', 'github', 'pr', 'session', 'db', 'debug', 'plugin', 'completion', '--help', '--version',
  ]),
}

/** `[[dd-]hh:]mm:ss` in milliseconds */
function elapsedMs(etime: string): number {
  const [clock, days] = etime.split('-').reverse()
  return (clock.split(':').reduce((total, part) => total * 60 + Number(part), 0) + Number(days ?? 0) * 86_400) * 1000
}

/** Terminal sessions in `ps -axo pid=,tty=,etime=,command=`. Runs started by a tool have no terminal. */
export function interactiveAgents(ps: string, now: number): Omit<LiveProcess, 'cwd' | 'conversations'>[] {
  return ps.split('\n').flatMap(line => {
    const [pid, tty, etime, program, ...args] = line.trim().split(/\s+/)
    if (!program || tty === '??' || tty === '?') return []
    const name = program.slice(program.lastIndexOf('/') + 1).replace(/\.exe$/, '')
    if (name !== 'agy' && name !== 'opencode') return []
    if (args.some(a => NOT_INTERACTIVE[name].has(a.split('=')[0]))) return []
    return [{ pid: Number(pid), kind: name, startedAt: now - elapsedMs(etime) }]
  })
}

/** Working folder and held agy conversations per pid, from `lsof -Fpfn` */
export function openPaths(lsof: string): Map<number, { cwd: string; conversations: string[] }> {
  const found = new Map<number, { cwd: string; conversations: string[] }>()
  let current: { cwd: string; conversations: string[] } | undefined
  let descriptor = ''
  for (const line of lsof.split('\n')) {
    const value = line.slice(1)
    if (line[0] === 'p') found.set(Number(value), current = { cwd: '', conversations: [] })
    else if (line[0] === 'f') descriptor = value
    else if (line[0] === 'n' && current) {
      if (descriptor === 'cwd') current.cwd = value
      const lock = /antigravity-cli\/presence\/([^/]+)\.lock$/.exec(value)
      if (lock) current.conversations.push(lock[1])
    }
  }
  return found
}

/** stdout, or null when the command could not answer */
function output(command: string, args: string[]): Promise<string | null> {
  return new Promise(resolve => {
    execFile(command, args, { timeout: SCAN_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      // lsof exits 1 when one of the pids has gone, which still answers for the rest
      resolve(error && !(error.code === 1 && !stderr) ? null : stdout)
    })
  })
}

export const scanProcesses: ProcessScan = async () => {
  if (process.platform === 'win32') return []
  const ps = await output('ps', ['-axo', 'pid=,tty=,etime=,command='])
  if (ps === null) return null
  const agents = interactiveAgents(ps, Date.now())
  if (agents.length === 0) return []
  const lsof = await output('lsof', ['-w', '-a', '-p', agents.map(a => a.pid).join(','), '-Fpfn'])
  if (lsof === null) return null
  const paths = openPaths(lsof)
  return agents.flatMap(a => {
    const open = paths.get(a.pid)
    return open ? [{ ...a, ...open }] : []
  })
}

/** The last answer, refreshed in the background so polling never waits */
export class ProcessTable {
  private processes: LiveProcess[] = []
  private failures = 0
  private scanning = false
  private scannedAt = -Infinity

  constructor(private readonly scan: ProcessScan = scanProcesses, private readonly now: () => number = Date.now) {}

  list(kind: LiveProcess['kind']): LiveProcess[] {
    if (!this.scanning && this.now() - this.scannedAt >= SCAN_EVERY_MS) {
      this.scanning = true
      void this.scan().catch(() => null).then(found => {
        this.scanning = false
        this.scannedAt = this.now()
        if (!found) {
          if (++this.failures >= MAX_FAILURES) this.processes = []
          return
        }
        this.failures = 0
        // The start time is worked out from a whole-second age: keep the first one
        const started = new Map(this.processes.map(p => [p.pid, p.startedAt]))
        this.processes = found.map(p => ({ ...p, startedAt: started.get(p.pid) ?? p.startedAt }))
      })
    }
    return this.processes.filter(p => p.kind === kind)
  }
}
