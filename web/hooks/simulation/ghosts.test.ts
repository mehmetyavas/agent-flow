import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent, SimulationEvent } from '../../lib/agent-types'
import { NODE } from '../../lib/agent-types'
import { LAYOUT, MAIN_SPAWN_GAP } from '../../lib/canvas-constants'
import { cameraScope, ghostIds } from '../../lib/finished-agents'
import { findAgentAt } from '../../components/agent-visualizer/canvas/hit-detection'
import { createEmptyState } from './types'
import { handleAgentSpawn } from './handle-agent-events'
import { processEvent, type ProcessEventContext } from './process-event'
import { separateBubbles } from './separate-teams'

const main = (s: string, over: Partial<Agent> = {}) => ({
  id: `${s}\u001fmain`, name: 'main', parentId: null, isMain: true, state: 'idle', spawnTime: 0,
  opacity: 1, scale: 1, x: 0, y: 0, messageBubbles: [], ...over,
}) as Agent
const gone = (s: string, over: Partial<Agent> = {}) => main(s, { state: 'complete', opacity: 0.5, ...over })
const sub = (s: string, n: number, over: Partial<Agent> = {}) =>
  main(s, { id: `${s}\u001fsub${n}`, parentId: `${s}\u001fmain`, isMain: false, state: 'thinking', ...over })
const map = (...list: Agent[]) => new Map(list.map(a => [a.id, a]))
const step = (agents: Map<string, Agent>) => separateBubbles(agents, new Map(), [], 0.016).agents
const settle = (agents: Map<string, Agent>) => { for (let i = 0; i < 900; i++) agents = step(agents); return agents }
const apart = (a: Agent, b: Agent) => Math.hypot(a.x - b.x, a.y - b.y)

for (const count of [2, 5, 8]) {
  test(`${count} live sessions settle close together without overlapping`, () => {
    const agents = settle(map(...Array.from({ length: count }, (_, i) => {
      const x = i * MAIN_SPAWN_GAP
      return [main(`s${i}`, { x }), sub(`s${i}`, 1, { x: x + 250 }), sub(`s${i}`, 2, { x: x - 250 })]
    }).flat()))
    assert.equal(step(agents), agents)
    const all = [...agents.values()]
    assert.ok(all.every(a => Math.abs(a.x) < 1300 && Math.abs(a.y) < 900))
    for (const a of all) for (const b of all) if (a !== b) assert.ok(apart(a, b) >= 2 * LAYOUT.agentRadius - 1)
    // Sub-agents have closed in on their orchestrator
    assert.ok(apart(agents.get('s0\u001fmain')!, agents.get('s0\u001fsub1')!) < 200)
  })
}

test('live and dead sessions take no room from each other', () => {
  const agents = settle(map(main('a'), gone('b', { pinned: true })))
  assert.equal(agents.get('a\u001fmain')!.x, 0)
  assert.equal(agents.get('b\u001fmain')!.x, 0)
})

test('many dead sessions settle around the live one and stay still', () => {
  const dead = Array.from({ length: 8 }, (_, i) => gone(`d${i}`, { x: 5000 + i * 900 }))
  const agents = settle(map(main('a'), ...dead))
  const parked = dead.map(d => agents.get(d.id)!)
  assert.ok(parked.every(d => Math.hypot(d.x, d.y) < 1000))
  for (const a of parked) for (const b of parked) if (a !== b) assert.ok(apart(a, b) > 150)
  assert.equal(step(agents), agents)
})

test('a dragged dead session stays where it was put; with nothing alive they pack together', () => {
  assert.equal(settle(map(main('a'), gone('b', { x: 9000, pinned: true }))).get('b\u001fmain')!.x, 9000)
  const only = settle(map(gone('b'), gone('c', { x: 9000 })))
  const d = apart(only.get('b\u001fmain')!, only.get('c\u001fmain')!)
  assert.ok(d > 150 && d < 600)
})

test('the camera frames only live sessions, or everything when none is', () => {
  const some = cameraScope(map(main('a'), gone('b')))
  assert.equal(some('a\u001fmain'), true)
  assert.equal(some('b\u001fmain'), false)
  assert.equal(cameraScope(map(gone('b')))('b\u001fmain'), true)
})

test('a live agent wins a click over a dead one, which is hit at its smaller size', () => {
  assert.equal(findAgentAt(0, 0, map(main('a'), gone('b'))), 'a\u001fmain')
  assert.equal(findAgentAt(0, 0, map(gone('b'))), 'b\u001fmain')
  assert.equal(findAgentAt(NODE.radiusMain - 1, 0, map(gone('b'))), null)
})

const ctx: ProcessEventContext = {
  getContextWindowSize: () => 1, syncForceSimulation() {}, findToolSlot: () => ({ x: 0, y: 0 }),
  blockIdCounter: { current: 0 }, skipForceSync: true,
}
const event = (type: SimulationEvent['type'], payload: Record<string, unknown>): SimulationEvent => ({ time: 0, type, payload })
const replay = (events: SimulationEvent[]) => events.reduce((s, e) => processEvent(e, s, ctx), createEmptyState())

test('a new session is placed beside the live ones only', () => {
  const state = { ...createEmptyState(), agents: map(main('a'), gone('b', { x: 5000 })) }
  handleAgentSpawn({ name: 'c\u001fmain', isMain: true }, 0, state as never, ctx)
  assert.equal(state.agents.get('c\u001fmain')!.x, MAIN_SPAWN_GAP)
})

test('clearing leaves the live alone, survives a rebuild, and new work returns the agent', () => {
  const log = [
    event('agent_spawn', { name: 'main', isMain: true }),
    event('agent_spawn', { name: 'done', parent: 'main' }),
    event('agent_spawn', { name: 'busy', parent: 'main' }),
    event('agent_complete', { name: 'done' }),
    event('agent_dismiss', { name: 'done' }),
    event('agent_dismiss', { name: 'busy' }),
  ]
  for (let i = 0; i < 2; i++) assert.deepEqual([...replay(log).agents.keys()], ['main', 'busy'])
  const back = replay([...log, event('agent_spawn', { name: 'done', parent: 'main' })])
  assert.ok(back.agents.has('done'))
  assert.equal(ghostIds(back.agents).size, 0)
})

test('a dead session given new work is alive again', () => {
  const state = { ...createEmptyState(), agents: map(main('a'), gone('b')) }
  assert.equal(ghostIds(state.agents).size, 1)
  handleAgentSpawn({ name: 'b\u001fmain', isMain: true }, 0, state as never, ctx)
  assert.equal(ghostIds(state.agents).size, 0)
  assert.equal(cameraScope(state.agents)('b\u001fmain'), true)
})
