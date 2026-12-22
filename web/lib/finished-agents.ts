import type { Agent } from './agent-types'
import { sessionOf } from './all-sessions'
import { FINISHED } from './canvas-constants'

export function isFinished(agent: Agent): boolean {
  return agent.state === 'complete' && !agent.isMain
}

/**
 * Agents that must not fade away: the latest finished sub-agents of each
 * orchestrator, and every ancestor of an agent that stays on screen.
 */
export function keptAgents(agents: Map<string, Agent>): Set<string> {
  const sessions = new Map<string, Agent[]>()
  for (const agent of agents.values()) {
    if (!isFinished(agent)) continue
    const session = sessionOf(agent.id) ?? ''
    const list = sessions.get(session)
    if (list) list.push(agent)
    else sessions.set(session, [agent])
  }
  const kept = new Set<string>()
  for (const list of sessions.values()) {
    list.sort((a, b) => (b.completeTime ?? 0) - (a.completeTime ?? 0))
    for (const a of list.slice(0, FINISHED.keepPerSession)) kept.add(a.id)
  }
  for (const agent of agents.values()) {
    if (isFinished(agent) && !kept.has(agent.id)) continue
    for (let p = agent.parentId; p && !kept.has(p); p = agents.get(p)?.parentId ?? null) kept.add(p)
  }
  return kept
}
