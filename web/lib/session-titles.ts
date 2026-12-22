/** Names the user gives sessions, and the one place a session's shown name comes from */
import type { Agent, TimelineEntry } from './agent-types'
import { sessionOf } from './all-sessions'

export const TITLE_MAX = 60
export const TITLES_KEPT = 200
const KEY = 'agent-flow:titles'

type Store = Pick<Storage, 'getItem' | 'setItem'>

function browserStore(): Store | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage } catch { return undefined }
}

/** Session id → the user's name for it. A missing or broken record reads as empty. */
export function loadTitles(store: Store | undefined = browserStore()): Map<string, string> {
  try {
    const saved: unknown = JSON.parse(store?.getItem(KEY) ?? '[]')
    if (!Array.isArray(saved)) return new Map()
    return new Map(saved.filter((e): e is [string, string] =>
      Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string' && e[1] !== '')
      .map(([id, name]) => [id, name.slice(0, TITLE_MAX)] as [string, string])
      .slice(-TITLES_KEPT))
  } catch {
    return new Map()
  }
}

/** Set or, with an empty name or the automatic one, drop a session's name */
export function renameSession(
  titles: ReadonlyMap<string, string>, sessionId: string, name: string, automatic = '',
  store: Store | undefined = browserStore(),
): Map<string, string> {
  const next = new Map(titles)
  const clean = name.trim().slice(0, TITLE_MAX).trim()
  const wasNamed = next.delete(sessionId)
  // Saving the automatic title untouched must not freeze it
  if (clean && (wasNamed || clean !== automatic.slice(0, TITLE_MAX).trim())) next.set(sessionId, clean)
  while (next.size > TITLES_KEPT) next.delete(next.keys().next().value!)
  try { store?.setItem(KEY, JSON.stringify([...next])) } catch { /* shown for this visit only */ }
  return next
}

/** The shown name of the session an orchestrator belongs to; undefined keeps its own */
export type TitleOf = (agentId: string) => string | undefined

export function titleResolver(
  sessions: ReadonlyArray<{ id: string; label: string }>,
  titles: ReadonlyMap<string, string>,
  /** Ids carry no session in a single-session view */
  selected: string | null,
): TitleOf {
  const labels = new Map(sessions.map(s => [s.id, titles.get(s.id) ?? s.label]))
  return id => labels.get(sessionOf(id) ?? selected ?? '') || undefined
}

export function titleAgents(agents: Map<string, Agent>, titleOf: TitleOf): Map<string, Agent> {
  let out = agents
  for (const [id, agent] of agents) {
    const title = agent.isMain ? titleOf(id) : undefined
    if (!title || title === agent.name) continue
    if (out === agents) out = new Map(agents)
    out.set(id, { ...agent, name: title })
  }
  return out
}

export function titleTimeline(
  entries: Map<string, TimelineEntry>, agents: Map<string, Agent>,
): Map<string, TimelineEntry> {
  let out = entries
  for (const [id, entry] of entries) {
    const agent = agents.get(id)
    if (!agent?.isMain || agent.name === entry.agentName) continue
    if (out === entries) out = new Map(entries)
    out.set(id, { ...entry, agentName: agent.name })
  }
  return out
}
