import { useEffect, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { api } from '@/lib/own-agents'
import { readPrompt, type TerminalPrompt } from '@/lib/terminal-prompt'

const SETTLE_MS = 150

/** Follows the agent's terminal without showing it, and tells what it asks */
export function useAgentPrompt(agentId: string | null, cols: number, rows: number): TerminalPrompt | null {
  const [prompt, setPrompt] = useState<TerminalPrompt | null>(null)
  useEffect(() => {
    if (!agentId) return
    const terminal = new Terminal({ cols, rows, scrollback: 0 })
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      const buffer = terminal.buffer.active
      const screen = Array.from({ length: terminal.rows }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '')
      const next = readPrompt(screen)
      setPrompt(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
    }
    void (async () => {
      try {
        const reader = (await api('GET', `agents/${agentId}/output`, undefined, stop.signal)).body!.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          terminal.write(value, () => { clearTimeout(timer); timer = setTimeout(look, SETTLE_MS) })
        }
      } catch { /* closed */ }
    })()
    return () => { stop.abort(); clearTimeout(timer); terminal.dispose(); setPrompt(null) }
  }, [agentId, cols, rows])
  return prompt
}
