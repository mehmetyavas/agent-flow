import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventStaysClosed, parseClosed, staysClosed, withClosedAgents, type Closed } from './closed-agents'

const session = { id: 's', label: 's', status: 'active' as const, startTime: 1_000_000, lastActivityTime: 1_000_000 }
const closed = (live: boolean): Closed => ({ sessions: { s: { at: 1_060_000, live } }, agents: {} })

test('a finished session comes back only for new work', () => {
  assert.ok(eventStaysClosed(closed(false), session, { type: 'message', time: 30 }), 'replayed history')
  assert.ok(eventStaysClosed(closed(false), session, { type: 'message', time: 65 }), 'last lines while closing')
  assert.ok(eventStaysClosed(closed(false), session, { type: 'agent_complete', time: 500 }))
  assert.ok(!eventStaysClosed(closed(false), session, { type: 'message', time: 500 }))
})

test('a running session stays closed until it is asked for', () => {
  assert.ok(eventStaysClosed(closed(true), session, { type: 'message', time: 5000 }))
  assert.ok(!staysClosed(closed(true), 'other', 0))
})

test('closed sub-agents leave the history when they were closed, not later', () => {
  const at = (time: number) => ({ time, type: 'message' as const, payload: {}, sessionId: 's' })
  const out = withClosedAgents([at(10), at(90)], session, { sessions: {}, agents: { s: { coder: 1_060_000 } } })
  assert.deepEqual(out.map(e => [e.type, e.time]), [['message', 10], ['agent_dismiss', 60], ['message', 90]])
})

test('damaged or old records are ignored', () => {
  assert.deepEqual(parseClosed('{bad', 0), { sessions: {}, agents: {} })
  assert.deepEqual(parseClosed('null', 0), { sessions: {}, agents: {} })
  assert.deepEqual(parseClosed('{"sessions":{"s":{"at":1,"live":true}}}', 1e12).sessions, {})
})
