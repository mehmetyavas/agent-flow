import type { SimulationEvent } from './agent-types'
import type { SessionInfo } from './bridge-types'

/** Pseudo session id of the tab that shows every session on one canvas */
export const ALL_SESSIONS = '__all__'

/** Every session calls its main agent "orchestrator", so ids carry their session in the shared view */
const SEPARATOR = '\u001f'
const AGENT_KEYS = ['name', 'parent', 'child', 'agent'] as const

export function scopedId(sessionId: string, name: string): string {
  return sessionId + SEPARATOR + name
}

/** Agent name without its session scope; plain names are returned as they are */
export function unscoped(id: string): string {
  return id.slice(id.indexOf(SEPARATOR) + 1)
}

export function sessionOf(id: string): string | null {
  const i = id.indexOf(SEPARATOR)
  return i < 0 ? null : id.slice(0, i)
}

/**
 * Rewrite a session's event for the shared view: agent ids get their session,
 * and the time (seconds since that session started) becomes wall-clock seconds
 * since `baseMs`, so events of different sessions can be ordered.
 */
export function toSharedEvent(event: SimulationEvent, session: SessionInfo, baseMs: number): SimulationEvent {
  const payload = { ...event.payload }
  for (const key of AGENT_KEYS) {
    if (typeof payload[key] === 'string') payload[key] = scopedId(session.id, payload[key])
  }
  if (event.type === 'agent_spawn' && payload.isMain) payload.displayName = session.label
  return {
    ...event,
    payload,
    time: Math.max(0, event.time + (session.startTime - baseMs) / 1000),
    sessionId: ALL_SESSIONS,
  }
}

/** Order-preserving merge of several sessions' histories into one */
export function mergeSessions(
  sessions: SessionInfo[], events: ReadonlyMap<string, SimulationEvent[]>, baseMs: number,
): SimulationEvent[] {
  return sessions
    .flatMap(s => (events.get(s.id) ?? []).map(e => toSharedEvent(e, s, baseMs)))
    .sort((a, b) => a.time - b.time)
}

/** Sets of agent ids per session; empty when fewer than two sessions are shown */
export function sessionGroups(ids: Iterable<string>): Set<string>[] {
  const groups = new Map<string, Set<string>>()
  for (const id of ids) {
    const session = sessionOf(id)
    if (!session) continue
    const group = groups.get(session)
    if (group) group.add(id)
    else groups.set(session, new Set([id]))
  }
  return groups.size > 1 ? [...groups.values()] : []
}
