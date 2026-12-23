/**
 * Shared types for the VS Code bridge protocol.
 *
 * These types mirror extension/src/protocol.ts and are kept separate
 * to avoid cross-project imports. When updating these, also update
 * the canonical definitions in extension/src/protocol.ts.
 */

export interface AgentEvent {
  time: number
  type: string
  payload: Record<string, unknown>
  sessionId?: string
}

export interface SessionInfo {
  id: string
  label: string
  status: 'active' | 'completed'
  startTime: number
  lastActivityTime: number
  /** Its program is open, but nothing has happened in it since the relay started watching */
  waiting?: boolean
}

/** One launch (or wake-up) of a sub-agent; mirrors AgentJob in the extension */
export interface AgentJob {
  id: string
  /** What the user asked the main agent, rather than a sub-agent's job */
  kind?: 'request'
  name: string
  model?: string
  status: 'running' | 'done' | 'stopped' | 'error'
  /** Epoch ms */
  start: number
  end?: number
  task: string
  summary?: string
}

export type ConnectionStatus = 'connected' | 'disconnected' | 'watching'
