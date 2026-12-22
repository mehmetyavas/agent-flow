import { NODE } from '@/lib/agent-types'
import { TEAM } from '@/lib/canvas-constants'
import { sessionGroups, sessionOf } from '@/lib/all-sessions'
import { groupTeams } from '@/lib/teams'
import type { ForceNode, SimulationState } from './types'

/** Push agents that are not in a team out of that team's bubble */
export function separateTeams(nodes: ForceNode[], teams: Set<string>[]): void {
  for (const team of teams) {
    const members = nodes.filter(n => team.has(n.id))
    if (members.length === 0) continue
    const cx = members.reduce((s, n) => s + (n.x ?? 0), 0) / members.length
    const cy = members.reduce((s, n) => s + (n.y ?? 0), 0) / members.length
    const r = Math.max(...members.map(n => Math.hypot((n.x ?? 0) - cx, (n.y ?? 0) - cy)))
      + NODE.radiusSub + TEAM.padding + TEAM.outsideGap
    for (const n of nodes) {
      if (team.has(n.id)) continue
      const dx = (n.x ?? 0) - cx, dy = (n.y ?? 0) - cy
      const d = Math.hypot(dx, dy) || 1
      if (d >= r) continue
      // Share the correction so a pinned node does not absorb all of it
      const push = (r - d) * 0.1
      n.vx = (n.vx ?? 0) + dx / d * push
      n.vy = (n.vy ?? 0) + dy / d * push
      for (const m of members) {
        m.vx = (m.vx ?? 0) - dx / d * push / members.length
        m.vy = (m.vy ?? 0) - dy / d * push / members.length
      }
    }
  }
}

/** Share of the remaining overlap removed per second */
const SEPARATE_RATE = 6

/**
 * Slide overlapping bubbles (and session clusters) apart. This moves the agents
 * themselves: the force simulation's manual ticks never write positions back.
 * Only like meets like: teams of one session, and whole sessions. A team pushed by
 * another session would stretch its own, which then pushes harder, without end.
 * A cluster holding a pinned
 * agent stays put, otherwise its free members would drift away from it forever.
 */
export function separateBubbles(
  agents: SimulationState['agents'],
  toolCalls: SimulationState['toolCalls'],
  discoveries: SimulationState['discoveries'],
  deltaTime: number,
): Pick<SimulationState, 'agents' | 'toolCalls' | 'discoveries'> {
  const clusters = [
    ...groupTeams(agents).map(t => t.members.map(m => m.id)),
    ...sessionGroups(agents.keys()).map(g => [...g]),
  ]
  const teamCount = clusters.length - sessionGroups(agents.keys()).length
  const pos = new Map([...agents].map(([id, a]) => [id, { x: a.x, y: a.y }]))
  const circle = (ids: string[]) => {
    const xs = ids.map(id => pos.get(id)!.x), ys = ids.map(id => pos.get(id)!.y)
    const x = (Math.min(...xs) + Math.max(...xs)) / 2
    const y = (Math.min(...ys) + Math.max(...ys)) / 2
    const r = Math.max(...ids.map(id => Math.hypot(pos.get(id)!.x - x, pos.get(id)!.y - y))) + NODE.radiusSub + TEAM.padding
    return { x, y, r }
  }
  const fixed = clusters.map(ids => ids.some(id => agents.get(id)!.pinned))
  const step = Math.min(1, deltaTime * SEPARATE_RATE)
  const moved = new Set<string>()

  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      if (fixed[i] && fixed[j]) continue
      if (i < teamCount && (j >= teamCount || sessionOf(clusters[i][0]) !== sessionOf(clusters[j][0]))) continue
      const a = circle(clusters[i]), b = circle(clusters[j])
      const dx = b.x - a.x, dy = b.y - a.y
      const d = Math.hypot(dx, dy)
      const overlap = a.r + b.r + TEAM.titleGap + TEAM.titleHeight - d
      if (overlap <= 0.5) continue
      const ux = d ? dx / d : 1, uy = d ? dy / d : 0
      const shift = (k: number, amount: number) => {
        if (fixed[k]) return
        for (const id of clusters[k]) {
          const p = pos.get(id)!
          p.x += ux * amount; p.y += uy * amount
          moved.add(id)
        }
      }
      // Overshoot by a pixel so the pair settles instead of creeping forever
      const push = (overlap * step + 1) / (fixed[i] || fixed[j] ? 1 : 2)
      shift(i, -push)
      shift(j, push)
    }
  }
  if (moved.size === 0) return { agents, toolCalls, discoveries }

  const newAgents = new Map(agents)
  const delta = new Map<string, { x: number; y: number }>()
  for (const id of moved) {
    const agent = agents.get(id)!, p = pos.get(id)!
    newAgents.set(id, { ...agent, ...p })
    delta.set(id, { x: p.x - agent.x, y: p.y - agent.y })
  }
  const newTools = new Map(toolCalls)
  for (const [id, tc] of toolCalls) {
    const d = delta.get(tc.agentId)
    if (d) newTools.set(id, { ...tc, x: tc.x + d.x, y: tc.y + d.y })
  }
  return {
    agents: newAgents,
    toolCalls: newTools,
    discoveries: discoveries.map(disc => {
      const d = delta.get(disc.agentId)
      return d ? { ...disc, x: disc.x + d.x, y: disc.y + d.y, targetX: disc.targetX + d.x, targetY: disc.targetY + d.y } : disc
    }),
  }
}
