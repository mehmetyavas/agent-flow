/**
 * Whether the Claude Code program behind a session is still open, from
 * `~/.claude/sessions/<pid>.json`. The key files beside them are never opened.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

function running(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Ids of the sessions some running program holds; null when that cannot be told */
export function openClaudeSessions(
  dir = path.join(os.homedir(), '.claude', 'sessions'), alive: (pid: number) => boolean = running,
): Set<string> | null {
  let files: string[]
  try { files = fs.readdirSync(dir) } catch { return null }
  const open = new Set<string>()
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue
    try {
      const { sessionId } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as { sessionId?: unknown }
      if (typeof sessionId === 'string' && alive(Number(file.slice(0, -5)))) open.add(sessionId)
    } catch { return null /* half written: ask again next time */ }
  }
  return open
}

/** Follows sessions from open to closed. One never seen open stays unknown. */
export class ClaudePresence {
  private open = new Set<string>()

  isOpen(sessionId: string): boolean { return this.open.has(sessionId) }

  /** Takes the latest answer and returns the sessions that have closed since the last */
  update(open: Set<string> | null): string[] {
    if (!open) return []
    const closed = [...this.open].filter(id => !open.has(id))
    this.open = open
    return closed
  }
}
