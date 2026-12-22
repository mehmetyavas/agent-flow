import type { Agent } from './agent-types'
import { NODE } from './agent-types'
import { unscoped } from './all-sessions'
import { ghostIds } from './finished-agents'
import { MIN_VISIBLE_OPACITY, TEAM } from './canvas-constants'

/**
 * Teams are named by the orchestrator, not by a fixed role list: a sub-agent
 * whose name starts with a bracketed tag — "[Checkout] researcher" — belongs to
 * that team under its parent. Untagged agents stay on their own.
 */
export function parseTeam(name: string): { team: string; role: string } | null {
  const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(unscoped(name))
  const team = m?.[1].trim()
  if (!m || !team) return null
  return { team, role: m[2].trim() || team }
}

/** Stable key of the agent's team, or null when it has none */
export function teamKey(agent: Pick<Agent, 'id' | 'parentId'>): string | null {
  const parsed = agent.parentId ? parseTeam(agent.id) : null
  return parsed ? JSON.stringify([agent.parentId, parsed.team.toLocaleLowerCase()]) : null
}

export interface Team {
  key: string
  name: string
  parentId: string
  /** In start order */
  members: Agent[]
}

export function groupTeams(agents: Map<string, Agent>): Team[] {
  const teams = new Map<string, Team>()
  for (const agent of agents.values()) {
    const key = teamKey(agent)
    if (!key || !agent.parentId) continue
    const team = teams.get(key)
    if (team) team.members.push(agent)
    else teams.set(key, { key, name: parseTeam(agent.id)!.team, parentId: agent.parentId, members: [agent] })
  }
  // A lone agent is not a team
  const real = [...teams.values()].filter(t => t.members.length > 1)
  for (const team of real) team.members.sort((a, b) => a.spawnTime - b.spawnTime)
  // Finished teams first, so working ones are drawn (and hit) on top
  const working = (t: Team) => Number(t.members.some(m => m.state !== 'complete'))
  return real.sort((a, b) => working(a) - working(b))
}

/** Ids of every agent that is shown inside a bubble */
export function teamedIds(agents: Map<string, Agent>): Set<string> {
  return new Set(groupTeams(agents).flatMap(t => t.members.map(m => m.id)))
}

export interface TeamBubble { x: number; y: number; r: number; opacity: number }

export function teamBubble(team: Team): TeamBubble | null {
  const visible = team.members.filter(m => m.opacity >= MIN_VISIBLE_OPACITY)
  if (visible.length === 0) return null
  const xs = visible.map(m => m.x), ys = visible.map(m => m.y)
  const x = (Math.min(...xs) + Math.max(...xs)) / 2
  const y = (Math.min(...ys) + Math.max(...ys)) / 2
  const r = Math.max(...visible.map(m => Math.hypot(m.x - x, m.y - y))) + NODE.radiusSub + TEAM.padding
  return { x, y, r, opacity: Math.max(...visible.map(m => m.opacity)) }
}

export function teamTitle(team: Team): string {
  const active = team.members.filter(m => m.state !== 'complete').length
  return `${team.name} · ${active}/${team.members.length} aktif`
}

/** Team whose bubble or title is at the given canvas-space point; the last drawn wins */
export function findTeamAt(x: number, y: number, agents: Map<string, Agent>): Team | null {
  // Live teams are drawn over the dead ones, so they are asked first
  const ghosts = ghostIds(agents)
  const dead = (t: Team) => Number(t.members.every(m => ghosts.has(m.id)))
  for (const team of groupTeams(agents).reverse().sort((a, b) => dead(a) - dead(b))) {
    const bubble = teamBubble(team)
    if (!bubble) continue
    const dx = x - bubble.x, dy = y - bubble.y
    if (Math.hypot(dx, dy) <= bubble.r) return team
    const halfW = Math.min(teamTitle(team).length * TEAM.titleCharWidth / 2, Math.max(bubble.r, TEAM.titleMinWidth / 2))
    const top = -bubble.r - TEAM.titleGap - TEAM.titleHeight
    if (Math.abs(dx) <= halfW && dy >= top && dy < 0) return team
  }
  return null
}

/** True when `next` started after `prev` had finished, i.e. the work moved on */
export function isHandoff(prev: Agent, next: Agent): boolean {
  return prev.completeTime !== undefined && prev.completeTime <= next.spawnTime
}
