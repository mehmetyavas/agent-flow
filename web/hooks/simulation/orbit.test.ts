import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from '../../lib/agent-types'
import { groupTeams, teamBubble } from '../../lib/teams'
import { separateBubbles } from './separate-teams'

const agent = (id: string, n: number, over: Partial<Agent> = {}) => ({
  id, name: id, parentId: 'main', isMain: false, state: 'thinking', spawnTime: n,
  opacity: 1, scale: 1, x: n * 7, y: 50, messageBubbles: [], ...over,
}) as Agent
const main = agent('main', 0, { parentId: null, isMain: true, x: 0, y: 0 })
const step = (agents: Map<string, Agent>) => separateBubbles(agents, new Map(), [], 0.016).agents
const settle = (...list: Agent[]) => {
  let agents = new Map(list.map(a => [a.id, a]))
  for (let i = 0; i < 900; i++) agents = step(agents)
  assert.equal(step(agents), agents, 'comes to rest')
  return agents
}
const angle = (from: { x: number; y: number }, to: { x: number; y: number }) =>
  Math.round((Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI + 360) % 360)

test('one goes below, two face each other, three stand 120 degrees apart', () => {
  for (const [count, angles] of [[1, [90]], [2, [90, 270]], [3, [90, 210, 330]]] as const) {
    const ids = Array.from({ length: count }, (_, i) => `job ${i + 1}`)
    const agents = settle(main, ...ids.map((id, i) => agent(id, i + 1)))
    assert.deepEqual(ids.map(id => angle(agents.get('main')!, agents.get(id)!)), angles)
  }
})

test('teams take places as a whole and never overlap', () => {
  const agents = settle(main, ...['A', 'B', 'C'].flatMap((t, i) =>
    [0, 1, 2].map(n => agent(`[${t}] ${n}`, i * 3 + n + 1, { x: n * 90, y: i * 10 }))))
  const bubbles = groupTeams(agents).map(t => teamBubble(t)!)
  assert.deepEqual(bubbles.map(b => angle(agents.get('main')!, b)).sort((a, b) => a - b), [90, 210, 330])
  for (const a of bubbles) for (const b of bubbles) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r)
})

test('work given further down grows outward', () => {
  const agents = settle(main, agent('a', 1), agent('b', 2, { parentId: 'a' }))
  const [m, a, b] = ['main', 'a', 'b'].map(id => agents.get(id)!)
  assert.equal(angle(m, a), 90)
  assert.equal(angle(a, b), 90)
})

test('finished work gives its place to working ones', () => {
  const agents = settle(main, agent('old', 1, { state: 'complete' }), agent('x', 2), agent('y', 3))
  assert.deepEqual(['x', 'y'].map(id => angle(agents.get('main')!, agents.get(id)!)), [90, 270])
})
