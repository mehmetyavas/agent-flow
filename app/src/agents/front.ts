/** Brings forward the program a session is open in, for sessions this app cannot write to */
import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** The outermost app around a process, from `ps -axo pid=,ppid=,comm=` */
export function hostApp(ps: string, pid: number): string | null {
  const table = new Map(ps.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    return m ? [[Number(m[1]), { parent: Number(m[2]), command: m[3] }] as const] : []
  }))
  let app: string | null = null
  const seen = new Set<number>()
  for (let at = pid; table.has(at) && !seen.has(at); at = table.get(at)!.parent) {
    seen.add(at)
    app = /^(\/.*?\.app)\/Contents\//.exec(table.get(at)!.command)?.[1] ?? app
  }
  return app
}

function pidOf(sessionId: string, dir = path.join(os.homedir(), '.claude', 'sessions')): number | null {
  const direct = /^opencode-pid-(\d+)$/.exec(sessionId)
  if (direct) return Number(direct[1])
  for (const file of fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f))) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).sessionId === sessionId) return Number(file.slice(0, -5))
    } catch { /* being written */ }
  }
  return null
}

const run = (command: string, args: string[]) => new Promise<string>((done, fail) =>
  execFile(command, args, { timeout: 5000, maxBuffer: 8 << 20 }, (error, out) => error ? fail(error) : done(out)))

export async function bringToFront(sessionId: string): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('Bu yalnız Mac’te çalışıyor')
  const pid = pidOf(sessionId)
  const app = pid === null ? null : hostApp(await run('/bin/ps', ['-axo', 'pid=,ppid=,comm=']), pid)
  if (!app) throw new Error('Açık olduğu program bulunamadı')
  await run('/usr/bin/open', ['-a', app])
}
