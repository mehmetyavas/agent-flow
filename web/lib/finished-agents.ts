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

export function sessionKey(id: string): string {
  return sessionOf(id) ?? ''
}

/** Sessions whose orchestrator has completed; an idle one is still alive */
export function deadSessions(agents: Map<string, Agent>): Set<string> {
  const dead = new Set<string>()
  for (const a of agents.values()) if (a.isMain && a.state === 'complete') dead.add(sessionKey(a.id))
  return dead
}

/** Agents drawn as dead: everything in a dead session, and finished sub-agents */
export function ghostIds(agents: Map<string, Agent>): Set<string> {
  const dead = deadSessions(agents)
  const ghosts = new Set<string>()
  for (const a of agents.values()) if (isFinished(a) || dead.has(sessionKey(a.id))) ghosts.add(a.id)
  return ghosts
}

/** Which agents the camera frames: the live sessions, or all when none is live */
export function cameraScope(agents: Map<string, Agent>): (id: string) => boolean {
  const dead = deadSessions(agents)
  const anyLive = [...agents.keys()].some(id => !dead.has(sessionKey(id)))
  return id => !anyLive || !dead.has(sessionKey(id))
}

/** 1 while a ghost is kept, falling to 0 as one that is not kept fades away */
export function ghostFade(agent: Agent): number {
  return Math.min(1, agent.opacity / FINISHED.opacity)
}
