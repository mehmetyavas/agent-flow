import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { SimulationEvent } from './agent-types'
import type { SessionInfo } from './bridge-types'
import { ALL_SESSIONS, mergeSessions, scopedId, sessionGroups, sessionOf, toSharedEvent, unscoped } from './all-sessions'
import { parseTeam, teamKey } from './teams'

const session = (id: string, startTime: number): SessionInfo =>
  ({ id, label: `İş ${id}`, status: 'active', startTime, lastActivityTime: startTime })
const spawn = (time: number, payload: Record<string, unknown>): SimulationEvent => ({ time, type: 'agent_spawn', payload })

test('keeps the main agents of two sessions apart and names them after their session', () => {
  const a = toSharedEvent(spawn(0, { name: 'orchestrator', isMain: true }), session('a', 1000), 1000)
  const b = toSharedEvent(spawn(0, { name: 'orchestrator', isMain: true }), session('b', 1000), 1000)
  assert.notEqual(a.payload.name, b.payload.name)
  assert.equal(a.payload.displayName, 'İş a')
  assert.equal(a.sessionId, ALL_SESSIONS)
})

test('scopes parent and child, leaves the source event untouched', () => {
  const source = spawn(1, { name: 'tester', parent: 'orchestrator', task: 'dene' })
  const shared = toSharedEvent(source, session('a', 0), 0)
  assert.equal(shared.payload.parent, scopedId('a', 'orchestrator'))
  assert.equal(shared.payload.task, 'dene')
  assert.equal(source.payload.name, 'tester')
})

test('merges histories on one clock', () => {
  const events = new Map([
    ['a', [spawn(0, { name: 'a0' }), spawn(20, { name: 'a20' })]],
    ['b', [spawn(5, { name: 'b5' })]],
  ])
  const merged = mergeSessions([session('a', 0), session('b', 10_000)], events, 0)
  assert.deepEqual(merged.map(e => [unscoped(e.payload.name as string), e.time]), [['a0', 0], ['b5', 15], ['a20', 20]])
})

test('teams with the same name in two sessions stay separate', () => {
  const key = (s: string) => teamKey({ id: scopedId(s, '[Sepet] tester'), parentId: scopedId(s, 'orchestrator') })
  assert.deepEqual(parseTeam(scopedId('a', '[Sepet] tester')), { team: 'Sepet', role: 'tester' })
  assert.notEqual(key('a'), key('b'))
})

test('plain ids have no session', () => {
  assert.equal(sessionOf('orchestrator'), null)
  assert.equal(unscoped('orchestrator'), 'orchestrator')
  assert.deepEqual(sessionGroups(['x', scopedId('a', 'y')]), [])
  assert.equal(sessionGroups([scopedId('a', 'y'), scopedId('b', 'y')]).length, 2)
})
