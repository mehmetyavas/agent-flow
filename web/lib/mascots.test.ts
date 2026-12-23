import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMessage, forgetNews, mascotsOf, NEWS_MS, RECENT_MS, takeNotices, type MascotWorld } from './mascots'
import type { AgentJob } from './bridge-types'

const NOW = 1_800_000_000_000
const session = { id: 'aaaa-1111', label: 'Demo', status: 'active' as const, startTime: NOW - 9000, lastActivityTime: NOW }
const job = (over: Partial<AgentJob> = {}): AgentJob => ({ id: 'j1', kind: 'request', name: 'x', status: 'running', start: NOW - 60_000, task: 'Sepeti düzelt', ...over })
const history = (...jobs: AgentJob[]) => ({ type: 'agent-event' as const, event: { time: 0, type: 'agent_history', payload: { jobs }, sessionId: session.id } })
const none = { sessions: {}, agents: {} }
const look = (w: MascotWorld, now = NOW) => mascotsOf(w, new Map(), none, now)

function world(...jobs: AgentJob[]) {
  const w: MascotWorld = new Map()
  applyMessage(w, { type: 'session-list', sessions: [session] }, NOW)
  applyMessage(w, history(...jobs), NOW)
  return w
}

test('a job that ends while watched is told with its time and summary', () => {
  const w = world(job())
  assert.equal(look(w)[0].state, 'busy')
  applyMessage(w, history(job({ status: 'done', end: NOW, summary: 'Sepet **toplamı** düzeldi.' })), NOW)
  assert.deepEqual(look(w)[0].bubble, { head: '✓ · 1 dk 0 sn', text: 'Sepet toplamı düzeldi.' })
  assert.equal(look(w)[0].state, 'happy')
  assert.equal(look(w, NOW + NEWS_MS)[0].bubble, undefined)
  assert.equal(look(w, NOW + NEWS_MS)[0].state, 'idle')
})

test('a finished request is notified once, with the report that came after it', () => {
  const w = world(job(), job({ id: 's1', kind: undefined }))
  applyMessage(w, history(job({ status: 'done', end: NOW }), job({ id: 's1', kind: undefined, status: 'done', end: NOW })), NOW)
  assert.deepEqual(takeNotices(w, NOW), [])
  applyMessage(w, history(job({ status: 'done', end: NOW, summary: 'Bitti.' })), NOW + 500)
  assert.deepEqual(takeNotices(w, NOW + 2000), [{ session: session.id, title: '✓ · 1 dk 0 sn', text: 'Bitti.' }])
  assert.deepEqual(takeNotices(w, NOW + 9000), [])
})

test('neither old history nor what the user stopped is notified', () => {
  assert.deepEqual(takeNotices(world(job({ status: 'done', end: NOW - 1000 })), NOW + 9000), [])
  const w = world(job())
  applyMessage(w, history(job({ status: 'stopped', end: NOW })), NOW)
  assert.deepEqual(takeNotices(w, NOW + 9000), [])
})

test('the history sent on connecting is not news', () => {
  assert.equal(look(world(job({ status: 'done', end: NOW - 1000 })))[0].bubble, undefined)
})

test('a sub-agent counts as a helper and is named when it ends; without a report its task is told', () => {
  const sub = job({ id: 's1', kind: undefined, name: 'tester' })
  const w = world(job(), sub)
  assert.equal(look(w)[0].helpers, 1)
  applyMessage(w, history({ ...sub, status: 'error', end: NOW }), NOW)
  assert.deepEqual(look(w)[0].bubble, { head: '✕ hata tester · 1 dk 0 sn', text: 'İşi: Sepeti düzelt' })
  assert.equal(look(w)[0].state, 'sad')
  forgetNews(w)
  assert.equal(look(w)[0].state, 'busy')
})

test('a permission wait shows until the agent moves on', () => {
  const w = world(job())
  const event = (type: string) => applyMessage(w, { type: 'agent-event', event: { time: 1, type, payload: {}, sessionId: session.id } }, NOW)
  event('permission_requested'); event('context_update')
  assert.equal(look(w)[0].state, 'asking')
  event('tool_call_end')
  assert.equal(look(w)[0].state, 'busy')
})

test('an agent without work for ten minutes has no face until it works again', () => {
  const w = world()
  const later = NOW + RECENT_MS
  assert.equal(look(w, later - 1).length, 1)
  assert.equal(look(w, later).length, 0)
  applyMessage(w, history(job({ status: 'done', end: NOW })), later)
  assert.equal(look(w, later).length, 0)
  applyMessage(w, { type: 'agent-event', event: { time: 1, type: 'tool_call_end', payload: {}, sessionId: session.id } }, later)
  assert.equal(look(w, later).length, 1)
})

test('long silent work keeps its face; what a waiting session left open does not', () => {
  const later = NOW + RECENT_MS
  assert.equal(look(world(job()), later)[0].state, 'busy')
  const w: MascotWorld = new Map()
  applyMessage(w, { type: 'session-list', sessions: [{ ...session, waiting: true }] }, NOW)
  applyMessage(w, history(job()), NOW)
  applyMessage(w, { type: 'agent-event', event: { time: 1, type: 'agent_complete', payload: {}, sessionId: session.id } }, later)
  assert.equal(look(w, later).length, 0)
})

test('an agent of ours says itself that it waits, even before it has a session', () => {
  const own = (over = {}) => ({ id: session.id, title: 'Benim', cwd: '/', activity: 'waiting' as const, queue: [], cols: 80, rows: 30, ...over })
  const seen = mascotsOf(world(job()), new Map(), none, NOW, [own(), own({ id: 'yeni-9', title: 'Yeni' })])
  assert.deepEqual(seen.map(m => [m.title, m.state, !!m.own]), [['Demo', 'asking', true], ['Yeni', 'asking', true]])
})

test('the step an agent is stuck on is told until it ends', () => {
  const w = world(job())
  const event = (type: string) => applyMessage(w, { type: 'agent-event', event: { time: 1, type, payload: { toolUseId: 't', tool: 'Bash', args: 'npm test' }, sessionId: session.id } }, NOW)
  event('tool_call_start')
  assert.equal(look(w)[0].step?.text, 'Bash: npm test')
  event('tool_call_end')
  assert.equal(look(w)[0].step, undefined)
})

test('ended and closed sessions have no face; the name given by the user is used', () => {
  const w = world()
  assert.equal(mascotsOf(w, new Map([[session.id, 'Mağaza']]), none, NOW)[0].path, '/magaza-aaaa1111')
  assert.equal(mascotsOf(w, new Map(), { sessions: { [session.id]: { at: NOW, live: true } }, agents: {} }, NOW).length, 0)
  applyMessage(w, { type: 'session-ended', sessionId: session.id }, NOW)
  assert.equal(look(w).length, 0)
})

test('an agent of ours that waits keeps its face however long it has been; an idle one does not come back as new', () => {
  const own = (activity: 'waiting' | 'idle') => [{ id: session.id, title: 'Benim', cwd: '/', activity, queue: [], cols: 80, rows: 30 }]
  const seen = (activity: 'waiting' | 'idle') => mascotsOf(world(), new Map(), none, NOW + RECENT_MS, own(activity))
  assert.deepEqual(seen('waiting').map(m => m.state), ['asking'])
  assert.equal(seen('idle').length, 0)
})
