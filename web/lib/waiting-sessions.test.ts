import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMessage, mascotsOf, type MascotWorld } from './mascots'
import { hiddenAsWaiting } from './waiting-sessions'

const NOW = 1_800_000_000_000
const session = (id: string, waiting?: true) => ({ id, label: id, status: 'active' as const, startTime: NOW, lastActivityTime: NOW, ...(waiting ? { waiting } : {}) })

test('the switch hides only waiting sessions', () => {
  assert.equal(hiddenAsWaiting(session('a', true), false), true)
  assert.equal(hiddenAsWaiting(session('a', true), true), false)
  assert.equal(hiddenAsWaiting(session('a'), false), false)
})

test('a hidden mascot comes out when its session wakes', () => {
  const world: MascotWorld = new Map()
  const ids = (show: boolean) => mascotsOf(world, new Map(), { sessions: {}, agents: {} }, NOW, [], show).map(m => m.id)
  applyMessage(world, { type: 'session-list', sessions: [session('a'), session('b', true)] }, NOW)
  assert.deepEqual(ids(true), ['a', 'b'])
  assert.deepEqual(ids(false), ['a'])
  applyMessage(world, { type: 'session-started', session: session('b') }, NOW)
  assert.deepEqual(ids(false), ['a', 'b'])
})
