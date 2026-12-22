import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from './agent-types'
import { FINISHED } from './canvas-constants'
import { scopedId } from './all-sessions'
import { keptAgents } from './finished-agents'

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, parentId: 'main', state: 'complete', completeTime: 0, ...over }) as Agent
const map = (...list: Agent[]) => new Map(list.map(a => [a.id, a]))
const many = (session: string, n: number) => Array.from({ length: n }, (_, i) =>
  agent(scopedId(session, `a${i}`), { completeTime: i }))

test('keeps the latest finished sub-agents of each orchestrator', () => {
  const n = FINISHED.keepPerSession
  const kept = keptAgents(map(...many('s', n + 2), ...many('t', 1)))
  assert.equal(kept.has(scopedId('s', 'a1')), false)
  assert.equal(kept.has(scopedId('s', 'a2')), true)
  assert.equal(kept.has(scopedId('t', 'a0')), true)
})

test('keeps the parent of an agent that stays on screen', () => {
  const old = agent('old', { completeTime: -1 })
  const newer = Array.from({ length: FINISHED.keepPerSession }, (_, i) => agent(`a${i}`, { completeTime: i }))
  assert.equal(keptAgents(map(old, ...newer)).has('old'), false)
  assert.equal(keptAgents(map(old, ...newer, agent('child', { parentId: 'old', state: 'thinking' }))).has('old'), true)
})
