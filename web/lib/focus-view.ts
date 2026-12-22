/** Show one session of the shared canvas. A view only: the simulation keeps every session. */
import { sessionOf } from './all-sessions'
import type { SimulationState } from '@/hooks/simulation/types'

type Scene = Pick<SimulationState, 'agents' | 'toolCalls' | 'discoveries' | 'edges' | 'particles'>

export const FOCUS_FADE_SECONDS = 0.25

/** `others` is how visible the other sessions still are, 1 to 0 */
export function focusScene(scene: Scene, sessionId: string, others: number): Scene {
  const mine = (id: string) => sessionOf(id) === sessionId
  const keep = others > 0.01
  const dim = <T extends { opacity: number }>(item: T, id: string): T | null =>
    mine(id) ? item : keep ? { ...item, opacity: item.opacity * others } : null
  const map = <T extends { opacity: number }>(items: Map<string, T>, owner: (key: string, item: T) => string) => {
    const out = new Map<string, T>()
    for (const [key, item] of items) {
      const shown = dim(item, owner(key, item))
      if (shown) out.set(key, shown)
    }
    return out
  }
  const edges = scene.edges.flatMap(e => dim(e, e.from) ?? [])
  const edgeIds = new Set(edges.map(e => e.id))
  return {
    agents: map(scene.agents, id => id),
    toolCalls: map(scene.toolCalls, (_, t) => t.agentId),
    discoveries: scene.discoveries.flatMap(d => dim(d, d.agentId) ?? []),
    edges,
    particles: scene.particles.filter(p => edgeIds.has(p.edgeId)),
  }
}

export function onlySession<T>(items: Map<string, T>, sessionId: string | null): Map<string, T> {
  return sessionId ? new Map([...items].filter(([id]) => sessionOf(id) === sessionId)) : items
}
