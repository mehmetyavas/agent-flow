export type AgentClient = 'claude' | 'codex' | 'opencode' | 'agy'

const quote = (path: string) => `'${path.replace(/'/g, `'\\''`)}'`

/** Shell line that continues a session in a terminal; null when it cannot be told */
export function resumeCommand(client: AgentClient | undefined, sessionId: string, cwd?: string): string | null {
  // The id ends up in a shell line: nothing but the characters real ids use
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null
  // Stands in for a session that has no id before its first message
  if (sessionId.startsWith('opencode-pid-')) return null
  const line = client === 'claude' ? `claude --resume ${sessionId}`
    : client === 'opencode' ? `opencode --session ${sessionId}`
      : client === 'agy' ? `agy --conversation ${sessionId}`
        : client === 'codex' ? `codex resume ${sessionId}`
          : null
  // eslint-disable-next-line no-control-regex
  return line && cwd && !/[\u0000-\u001f\u007f]/.test(cwd) ? `cd ${quote(cwd)} && ${line}` : line
}
