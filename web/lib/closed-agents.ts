import type { SimulationEvent } from './agent-types'
import type { SessionInfo } from './bridge-types'

/** What the user closed on this screen, kept between visits. Nothing is deleted. */
export interface Closed {
  /** `live`: still running elsewhere, so its work must not bring it back */
  sessions: Record<string, { at: number; live: boolean }>
  /** Finished sub-agents by session, with the time each was closed */
  agents: Record<string, Record<string, number>>
}

const KEY = 'agent-flow:closed'
const KEEP_MS = 7 * 86_400_000
/** A program that is closing still writes its last lines */
const SETTLE_MS = 10_000

export function parseClosed(text: string | null, now: number): Closed {
  const closed: Closed = { sessions: {}, agents: {} }
  try {
    const saved = JSON.parse(text ?? '{}') as Partial<Closed> | null
    for (const [id, s] of Object.entries(saved?.sessions ?? {})) {
      if (typeof s?.at === 'number' && now - s.at < KEEP_MS) closed.sessions[id] = { at: s.at, live: s.live === true }
    }
    for (const [id, names] of Object.entries(saved?.agents ?? {})) {
      const recent = Object.entries(names ?? {}).filter(([, at]) => typeof at === 'number' && now - at < KEEP_MS)
      if (recent.length) closed.agents[id] = Object.fromEntries(recent)
    }
  } catch { /* unreadable: nothing is closed */ }
  return closed
}

export function loadClosed(): Closed {
  try { return parseClosed(window.localStorage.getItem(KEY), Date.now()) } catch { return parseClosed(null, 0) }
}

export function saveClosed(closed: Closed): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(closed)) } catch { /* this visit only */ }
}

/** Whether activity at `at` (ms) leaves the session closed */
export function staysClosed(closed: Closed, sessionId: string, at: number): boolean {
  const entry = closed.sessions[sessionId]
  return !!entry && (entry.live || at <= entry.at + SETTLE_MS)
}

/** The same for one event: finishing is no reason to come back */
export function eventStaysClosed(closed: Closed, session: SessionInfo, event: { type: string; time: number }): boolean {
  if (!closed.sessions[session.id]) return false
  return event.type === 'agent_complete' || event.type === 'agent_dismiss'
    || staysClosed(closed, session.id, session.startTime + event.time * 1000)
}

/** A session's history with its closed sub-agents taken off at the moment they were closed */
export function withClosedAgents(events: SimulationEvent[], session: SessionInfo, closed: Closed): SimulationEvent[] {
  const names = Object.entries(closed.agents[session.id] ?? {})
  if (!names.length) return events
  const gone = names.map(([name, at]): SimulationEvent => ({
    time: Math.max(0, (at - session.startTime) / 1000), type: 'agent_dismiss', payload: { name }, sessionId: session.id,
  }))
  return [...events, ...gone].sort((a, b) => a.time - b.time)
}
