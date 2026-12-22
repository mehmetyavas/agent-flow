/** What a right-click on an agent or a team bubble offers */
import type { Agent } from './agent-types'
import { ghostIds, sessionKey } from './finished-agents'
import { groupTeams } from './teams'

export interface MenuActions {
  /** Orchestrator id whose session can be renamed */
  rename?: string
  /** Agents "Kapat" takes off the screen */
  close?: string[]
  /** Agents "Ekibi kapat" takes off the screen */
  closeTeam?: string[]
}

/** `bubble` means the team's bubble was hit, with `id` one of its members */
export function menuActions(agents: Map<string, Agent>, id: string, bubble = false): MenuActions {
  const agent = agents.get(id)
  if (!agent) return {}
  const ghosts = ghostIds(agents)
  const team = groupTeams(agents).find(t => t.members.some(m => m.id === id))
  const deadTeam = team && team.members.every(m => ghosts.has(m.id)) ? team.members.map(m => m.id) : undefined
  if (bubble) return deadTeam ? { close: deadTeam } : {}
  if (agent.isMain) {
    return {
      rename: id,
      ...(ghosts.has(id) ? { close: [...agents.keys()].filter(k => sessionKey(k) === sessionKey(id)) } : {}),
    }
  }
  if (!ghosts.has(id)) return {}
  const close = new Set([id])
  // Walk down to the finished descendants; a later pass picks up deeper ones
  for (let size = 0; size !== close.size;) {
    size = close.size
    for (const a of agents.values()) if (a.parentId && close.has(a.parentId) && ghosts.has(a.id)) close.add(a.id)
  }
  return { close: [...close], ...(deadTeam ? { closeTeam: deadTeam } : {}) }
}
