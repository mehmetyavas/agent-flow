import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from '../../lib/agent-types'
import { FINISHED } from '../../lib/canvas-constants'
import { teamBubble, groupTeams } from '../../lib/teams'
import { createEmptyState } from './types'
import { computeNextFrame } from './animate'
import { snapVisualState } from './snap-visual-state'
import { separateBubbles } from './separate-teams'

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, parentId: 'main', state: 'thinking', spawnTime: 0, opacity: 1, scale: 1, timeAlive: 0, x: 0, y: 0, messageBubbles: [], ...over }) as Agent
const map = (...list: Agent[]) => new Map(list.map(a => [a.id, a]))
const options = { useMockData: false, mockScenarioLength: 0, mockScenarioEndTime: 0 }

test('a finished sub-agent settles dimmed, live and after a seek; new work restores it', () => {
  let state = { ...createEmptyState(), agents: map(agent('a', { state: 'complete', completeTime: 0 })) }
  for (let i = 0; i < 100; i++) state = computeNextFrame(state, 0.1, i, i, state, options)
  assert.equal(state.agents.get('a')!.opacity, FINISHED.opacity)
  assert.equal(snapVisualState(state, 100).agents.get('a')!.opacity, FINISHED.opacity)
  state.agents.set('a', { ...state.agents.get('a')!, state: 'idle' })
  for (let i = 0; i < 10; i++) state = computeNextFrame(state, 0.1, i, i, state, options)
  assert.equal(state.agents.get('a')!.opacity, 1)
})

const settle = (agents: Map<string, Agent>) => {
  for (let i = 0; i < 200; i++) agents = separateBubbles(agents, new Map(), [], 0.016).agents
  return agents
}
const two = (over: Partial<Agent> = {}) => map(
  agent('[A] 1', { x: -50, ...over }), agent('[A] 2', { x: 50 }),
  agent('[B] 1', { x: 0 }), agent('[B] 2', { x: 100 }),
)

test('overlapping bubbles move apart as groups; a pinned one stays put', () => {
  const free = settle(two())
  const [a, b] = groupTeams(free).map(t => teamBubble(t)!)
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r)
  assert.ok(Math.abs(free.get('[A] 2')!.x - free.get('[A] 1')!.x - 100) < 0.001)

  const pinned = settle(two({ pinned: true }))
  assert.equal(pinned.get('[A] 1')!.x, -50)
  assert.equal(pinned.get('[A] 2')!.x, 50)
  assert.ok(pinned.get('[B] 1')!.x > 200)
})

test('a session moves the team inside it as one, without pushing it apart', () => {
  const agents = settle(map(agent('s\u001f[A] 1'), agent('s\u001f[A] 2', { x: 100 }), agent('t\u001fmain', { x: 9000 })))
  assert.ok(Math.abs(agents.get('s\u001f[A] 2')!.x - agents.get('s\u001f[A] 1')!.x - 100) < 0.001)
})

test('overlapping sessions with teams of their own settle instead of flying apart', () => {
  const session = (s: string, x: number) => [
    agent(`${s}\u001fmain`, { x, parentId: null, isMain: true }),
    ...[1, 2].map(i => agent(`${s}\u001f[T] ${i}`, { x: i * 40, y: 200, parentId: `${s}\u001fmain` })),
  ]
  const once = settle(map(...session('a', 0), ...session('b', 100), ...session('c', 200)))
  assert.ok([...once.values()].every(a => Math.hypot(a.x, a.y) < 3000))
  assert.equal(settle(once), once)
})

test('a finished orchestrator stays visible even when it ended before fading in', () => {
  let state = { ...createEmptyState(), agents: map(agent('m', { parentId: null, isMain: true, state: 'complete', opacity: 0 })) }
  for (let i = 0; i < 100; i++) state = computeNextFrame(state, 0.1, i, i, state, options)
  assert.equal(state.agents.get('m')!.opacity, FINISHED.mainOpacity)
})
