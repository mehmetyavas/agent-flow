import { NODE } from '@/lib/agent-types'
import { LAYOUT, TEAM } from '@/lib/canvas-constants'
import { ghostIds, deadSessions, sessionKey } from '@/lib/finished-agents'
import { sessionGroups } from '@/lib/all-sessions'
import { groupTeams } from '@/lib/teams'
import { orbit, type OrbitNode } from './orbit'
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
const TITLE = TEAM.titleGap + TEAM.titleHeight

interface Circle { x: number; y: number; r: number }
/** What moves as one inside a session: a team, or a lone agent */
interface Unit extends Circle { ids: string[]; parentId: string | null; team: boolean; ghost: boolean }

/**
 * Lay the graph out by moving the agents themselves: the force simulation's manual
 * ticks never write positions back. The rules, none of which feeds another:
 * working agents and teams stand around their parent at equal angles; finished
 * ones do so only while nothing is working there, else they are drawn toward it
 * as far as nothing is in the way; sessions travel to
 * places that depend on their size alone, live ones packed in the middle and dead
 * ones around them. Live and dead never take room from each other. Anything
 * holding a pinned agent stays put.
 */
export function separateBubbles(
  agents: SimulationState['agents'],
  toolCalls: SimulationState['toolCalls'],
  discoveries: SimulationState['discoveries'],
  deltaTime: number,
): Pick<SimulationState, 'agents' | 'toolCalls' | 'discoveries'> {
  const ghosts = ghostIds(agents)
  const teams = groupTeams(agents)
  const pos = new Map([...agents].map(([id, a]) => [id, { x: a.x, y: a.y }]))
  const moved = new Set<string>()
  const isFixed = (ids: string[]) => ids.some(id => agents.get(id)!.pinned)
  const shift = (ids: string[], x: number, y: number) => {
    for (const id of ids) {
      const p = pos.get(id)!
      p.x += x; p.y += y
      moved.add(id)
    }
  }
  const circle = (ids: string[]): Circle => {
    const xs = ids.map(id => pos.get(id)!.x), ys = ids.map(id => pos.get(id)!.y)
    const x = (Math.min(...xs) + Math.max(...xs)) / 2
    const y = (Math.min(...ys) + Math.max(...ys)) / 2
    const r = Math.max(...ids.map(id => Math.hypot(pos.get(id)!.x - x, pos.get(id)!.y - y))) + NODE.radiusSub + TEAM.padding
    return { x, y, r }
  }

  // ─── Teams of one session push apart ─────────────────────────────────────
  const groups = teams.map(t => {
    const ids = t.members.map(m => m.id)
    return { ids, parentId: t.parentId, ghost: ids.every(id => ghosts.has(id)), fixed: isFixed(ids) }
  })
  const step = Math.min(1, deltaTime * SEPARATE_RATE)
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const g = groups[i], h = groups[j]
      // Working teams have places of their own; only one the user moved can be in the way
      if (!g.ghost && !g.fixed && !h.fixed && agents.has(g.parentId) && agents.has(h.parentId)) continue
      if ((g.fixed && h.fixed) || g.ghost !== h.ghost || sessionKey(g.ids[0]) !== sessionKey(h.ids[0])) continue
      const a = circle(g.ids), b = circle(h.ids)
      const dx = b.x - a.x, dy = b.y - a.y
      const d = Math.hypot(dx, dy)
      const overlap = a.r + b.r + TITLE - d
      if (overlap <= 0.5) continue
      const ux = d ? dx / d : 1, uy = d ? dy / d : 0
      // Overshoot by a pixel so the pair settles instead of creeping forever
      const push = (overlap * step + 1) / (g.fixed || h.fixed ? 1 : 2)
      if (!g.fixed) shift(g.ids, -ux * push, -uy * push)
      if (!h.fixed) shift(h.ids, ux * push, uy * push)
    }
  }

  // ─── What stands around a parent ─────────────────────────────────────────
  const share = Math.min(1, deltaTime * LAYOUT.pullRate)
  const teamed = new Set(groups.flatMap(g => g.ids))
  const units: Unit[] = [
    ...groups.map(g => ({ ...circle(g.ids), ids: g.ids, parentId: g.parentId, team: true, ghost: g.ghost })),
    ...[...agents.values()].filter(a => !teamed.has(a.id)).map(a => ({
      ...pos.get(a.id)!, r: a.isMain ? LAYOUT.mainRadius : LAYOUT.agentRadius,
      ids: [a.id], parentId: a.parentId, team: false, ghost: ghosts.has(a.id),
    })),
  ]
  const bySession = new Map<string, Unit[]>()
  for (const unit of units) {
    const key = sessionKey(unit.ids[0])
    const list = bySession.get(key)
    if (list) list.push(unit)
    else bySession.set(key, [unit])
  }
  // ─── Equal angles around the parent ──────────────────────────────────────
  const started = (u: Unit) => Math.min(...u.ids.map(id => agents.get(id)!.spawnTime))
  const orbiting = new Set<Unit>()
  for (const list of bySession.values()) {
    const unitOf = new Map(list.flatMap(u => u.ids.map(id => [id, u] as const)))
    const nodes = new Map<Unit, OrbitNode>(list.map(u =>
      [u, { x: u.x, y: u.y, r: u.r + (u.team ? TITLE : 0), fixed: isFixed(u.ids), children: [] }]))
    const childrenOf = new Map<Unit, Unit[]>()
    const roots: Unit[] = []
    for (const u of [...list].sort((a, b) => started(a) - started(b))) {
      const parent = u.parentId ? unitOf.get(u.parentId) : undefined
      if (!parent || parent === u) roots.push(u)
      else childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), u])
    }
    for (const [parent, children] of childrenOf) {
      const working = children.filter(c => !c.ghost)
      const around = working.length > 0 ? working : children.length <= LAYOUT.maxGhostOrbit ? children : []
      nodes.get(parent)!.children = around.map(c => nodes.get(c)!)
    }
    for (const root of roots) {
      const places = orbit(nodes.get(root)!, LAYOUT.orbitGap)
      for (const u of list) {
        const to = places.get(nodes.get(u)!)
        if (!to) continue
        orbiting.add(u)
        if (isFixed(u.ids)) continue
        const dx = to.x - u.x, dy = to.y - u.y
        const left = Math.hypot(dx, dy)
        if (left <= 0.5) continue
        const part = left < 2 ? 1 : share
        shift(u.ids, dx * part, dy * part)
        u.x += dx * part; u.y += dy * part
      }
    }
  }

  // ─── The rest gathers toward the parent, as far as there is room ─────────
  for (const unit of units) {
    const parent = unit.parentId ? pos.get(unit.parentId) : undefined
    if (!parent || orbiting.has(unit) || isFixed(unit.ids)) continue
    const dx = parent.x - unit.x, dy = parent.y - unit.y
    const d = Math.hypot(dx, dy)
    const others = bySession.get(sessionKey(unit.ids[0]))!.filter(o => o !== unit && (unit.ghost || !o.ghost))
    // Shorten the step until it fits; below a pixel the unit has arrived
    for (let move = Math.min(d, Math.max(1, d * share)); move >= 1; move /= 2) {
      const x = unit.x + dx / d * move, y = unit.y + dy / d * move
      const clear = others.every(o => {
        const next = Math.hypot(o.x - x, o.y - y)
        return next >= unit.r + o.r + (unit.team || o.team ? TITLE : 0) || next >= Math.hypot(o.x - unit.x, o.y - unit.y)
      })
      if (!clear) continue
      shift(unit.ids, x - unit.x, y - unit.y)
      unit.x = x; unit.y = y
      break
    }
  }

  // ─── Sessions travel to their places ─────────────────────────────────────
  const dead = deadSessions(agents)
  const sessions = sessionGroups(agents.keys()).map(g => {
    const ids = [...g]
    const isDead = dead.has(sessionKey(ids[0]))
    // A live session takes only the room its live agents need, but moves as a whole
    const live = isDead ? [] : ids.filter(id => !ghosts.has(id))
    return { ids, core: live.length ? live : ids, dead: isDead, fixed: isFixed(ids) }
  })
  type Session = typeof sessions[number]
  const travel = (s: Session, to: { x: number; y: number }) => {
    const at = circle(s.core)
    const dx = to.x - at.x, dy = to.y - at.y
    const left = Math.hypot(dx, dy)
    if (left <= 0.5) return
    const part = left < 2 ? 1 : share
    shift(s.ids, dx * part, dy * part)
  }
  const anyLive = sessions.some(s => !s.dead)
  const middle = sessions.filter(s => s.dead !== anyLive)
  const pinned = middle.filter(s => s.fixed).map(s => circle(s.core))
  const packed = middle.filter(s => !s.fixed)
  if (packed.length > 0) {
    // Rows, each centred, with as many columns as suits a wide screen
    const columns = Math.min(packed.length, Math.max(1, Math.round(Math.sqrt(packed.length * LAYOUT.aspect))))
    const rows: { s: Session; r: number }[][] = []
    packed.forEach((s, i) => {
      if (i % columns === 0) rows.push([])
      rows[rows.length - 1].push({ s, r: circle(s.core).r + LAYOUT.sessionGap / 2 })
    })
    const heights = rows.map(row => 2 * Math.max(...row.map(c => c.r)))
    let top = -heights.reduce((a, b) => a + b, 0) / 2
    rows.forEach((row, n) => {
      let left = -row.reduce((sum, c) => sum + 2 * c.r, 0) / 2
      for (const { s, r } of row) {
        const to = { x: left + r, y: top + heights[n] / 2 }
        // Make way for what the user put there
        for (const p of pinned) {
          const d = Math.hypot(to.x - p.x, to.y - p.y)
          const need = p.r + r + LAYOUT.sessionGap / 2
          if (d >= need) continue
          to.x = p.x + (d ? (to.x - p.x) / d : 1) * need
          to.y = p.y + (d ? (to.y - p.y) / d : 0) * need
        }
        travel(s, to)
        left += 2 * r
      }
      top += heights[n]
    })
  }

  // Dead sessions gather at the edge of the live group, partly behind it,
  // in rings flattened to the shape of the screen, so they stay in view
  const parked = anyLive ? sessions.filter(s => s.dead && !s.fixed) : []
  if (parked.length > 0) {
    const live = circle([...agents.keys()].filter(id => !ghosts.has(id)))
    const size = Math.max(...parked.map(s => circle(s.core).r))
    const cell = 2 * size + LAYOUT.sessionGap
    let ring = Math.max(live.r, size + LAYOUT.mainRadius)
    for (let i = 0; i < parked.length; ring += cell * LAYOUT.aspect) {
      const count = Math.min(parked.length - i, Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, cell * LAYOUT.aspect / (2 * ring))))))
      for (let n = 0; n < count; n++, i++) {
        const angle = n * 2 * Math.PI / count
        travel(parked[i], { x: live.x + Math.cos(angle) * ring, y: live.y + Math.sin(angle) * ring / LAYOUT.aspect })
      }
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
