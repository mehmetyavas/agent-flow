import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from './agent-types'
import { scopedId } from './all-sessions'
import { loadTitles, renameSession, titleResolver, titleAgents, titleTimeline, TITLE_MAX, TITLES_KEPT } from './session-titles'
import { focusScene, onlySession } from './focus-view'
import { menuActions } from './context-actions'
import { byRequest, groupJobs, jobsFromEvents, mergeJobs, requestsFromEvents, JOBS_KEPT } from './job-history'
import type { AgentJob } from './bridge-types'

function store(initial?: string) {
  let value = initial ?? null
  return { getItem: () => value, setItem: (_: string, v: string) => { value = v } }
}

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, name: id, parentId: null, isMain: false, state: 'thinking', opacity: 1, spawnTime: 0, x: 0, y: 0, ...over }) as Agent
const map = (...list: Agent[]) => new Map(list.map(a => [a.id, a]))

test('a saved name survives a reload, and empty returns to the automatic title', () => {
  const s = store()
  renameSession(new Map(), 's1', `  ${'u'.repeat(80)}  `, 'Otomatik', s)
  assert.equal(loadTitles(s).get('s1'), 'u'.repeat(TITLE_MAX))
  renameSession(loadTitles(s), 's1', '   ', 'Otomatik', s)
  assert.equal(loadTitles(s).has('s1'), false)
  renameSession(new Map(), 's1', 'Otomatik', 'Otomatik', s)
  assert.equal(loadTitles(s).has('s1'), false)
})

test('a broken or missing store reads as empty, and the record stays bounded', () => {
  for (const bad of ['{', '{"a":1}', '[1,[2,3],["x",""]]']) assert.equal(loadTitles(store(bad)).size, 0)
  assert.equal(loadTitles(undefined).size, 0)
  const full = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') } }
  assert.equal(loadTitles(full).size, 0)
  assert.equal(renameSession(new Map(), 's', 'ad', '', full).get('s'), 'ad')
  const s = store()
  let titles = new Map<string, string>()
  for (let i = 0; i < TITLES_KEPT + 3; i++) titles = renameSession(titles, `s${i}`, 'ad', '', s)
  assert.equal(loadTitles(s).size, TITLES_KEPT)
  assert.equal(loadTitles(s).has('s2'), false)
})

test('orchestrators take their name from one resolver, in both kinds of view', () => {
  const sessions = [{ id: 's1', label: 'Otomatik bir' }, { id: 's2', label: 'Otomatik iki' }]
  const titleOf = titleResolver(sessions, new Map([['s2', 'U CMS']]), 's1')
  const shared = titleAgents(map(agent(scopedId('s2', 'orchestrator'), { isMain: true }), agent(scopedId('s2', 'coder'))), titleOf)
  assert.deepEqual([...shared.values()].map(a => a.name), ['U CMS', scopedId('s2', 'coder')])
  const single = titleAgents(map(agent('orchestrator', { isMain: true })), titleOf)
  assert.equal(single.get('orchestrator')!.name, 'Otomatik bir')
  assert.equal(single.get('orchestrator')!.id, 'orchestrator')
  const timeline = titleTimeline(new Map([['orchestrator', { agentName: 'eski' } as never]]), single)
  assert.equal(timeline.get('orchestrator')!.agentName, 'Otomatik bir')
})

test('focus hides other sessions without touching them', () => {
  const a = scopedId('a', 'orchestrator'), b = scopedId('b', 'orchestrator')
  const agents = map(agent(a, { isMain: true }), agent(b, { isMain: true }))
  const scene = {
    agents,
    toolCalls: new Map([['t', { agentId: b, opacity: 1 }]]) as never,
    discoveries: [{ agentId: b, opacity: 1 }] as never,
    edges: [{ id: 'ea', from: a, opacity: 1 }, { id: 'eb', from: b, opacity: 1 }] as never,
    particles: [{ edgeId: 'ea' }, { edgeId: 'eb' }] as never,
  }
  const only = focusScene(scene, 'a', 0)
  assert.deepEqual([...only.agents.keys()], [a])
  assert.equal(only.toolCalls.size + only.discoveries.length, 0)
  assert.deepEqual([only.edges.length, only.particles.length], [1, 1])
  assert.equal(focusScene(scene, 'a', 0.5).agents.get(b)!.opacity, 0.5)
  assert.equal(agents.get(b)!.opacity, 1)
  assert.equal(agents.size, 2)
  assert.equal(onlySession(agents, null), agents)
  assert.deepEqual([...onlySession(agents, 'a').keys()], [a])
})

test('the menu closes only what is finished', () => {
  const done = { state: 'complete' as const }
  const agents = map(
    agent('main', { isMain: true, state: 'idle' }),
    agent('[A] one', { parentId: 'main', ...done }),
    agent('[A] two', { parentId: 'main', ...done }),
    agent('[B] one', { parentId: 'main', ...done }),
    agent('[B] two', { parentId: 'main' }),
    agent('child', { parentId: '[B] one', ...done }),
    agent('busy', { parentId: 'main' }),
  )
  assert.deepEqual(menuActions(agents, 'main'), { rename: 'main' })
  assert.deepEqual(menuActions(agents, 'busy'), {})
  assert.deepEqual(menuActions(agents, '[A] one', true), { close: ['[A] one', '[A] two'] })
  assert.deepEqual(menuActions(agents, '[B] one', true), {})
  assert.deepEqual(menuActions(agents, '[A] one'), { close: ['[A] one'], closeTeam: ['[A] one', '[A] two'] })
  assert.deepEqual(menuActions(agents, '[B] one'), { close: ['[B] one', 'child'] })
  agents.set('main', agent('main', { isMain: true, ...done }))
  assert.deepEqual(menuActions(agents, 'main'), { rename: 'main', close: [...agents.keys()] })
})

test('history merges by launch, groups by task and falls back to events', () => {
  const job = (id: string, name: string, start: number): AgentJob => ({ id, name, start, status: 'running', task: '' })
  const jobs = new Map<string, AgentJob>()
  mergeJobs(jobs, [job('1', '[A] x', 1), job('2', 'y', 2)])
  mergeJobs(jobs, [{ ...job('1', '[A] x', 1), status: 'done' }])
  assert.equal(jobs.size, 2)
  assert.equal(jobs.get('1')!.status, 'done')
  assert.deepEqual(groupJobs([...jobs.values()]).map(g => g.task), ['Diğer', 'A'])
  mergeJobs(jobs, Array.from({ length: JOBS_KEPT }, (_, i) => job(`n${i}`, 'z', i)))
  assert.equal(jobs.size, JOBS_KEPT)

  const seen = jobsFromEvents([
    { time: 1, type: 'agent_spawn', payload: { name: 'w', task: 't' } },
    { time: 3, type: 'agent_complete', payload: { name: 'w' } },
    { time: 4, type: 'agent_spawn', payload: { name: 'w', task: 't2' } },
  ], 1000)
  assert.deepEqual(seen.map(j => [j.status, j.start, j.end]), [['done', 2000, 4000], ['running', 5000, undefined]])
})

test('jobs are listed under the request they were launched for', () => {
  const job = (id: string, start: number, kind?: 'request'): AgentJob => ({ id, kind, name: id, start, status: 'done', task: '' })
  const ids = byRequest([job('r1', 10, 'request'), job('r2', 20, 'request'), job('a', 5), job('b', 12), job('c', 21), job('d', 25)])
    .map(g => [g.request?.id ?? null, g.jobs.map(j => j.id)])
  assert.deepEqual(ids, [['r2', ['d', 'c']], ['r1', ['b']], [null, ['a']]])
  assert.deepEqual(byRequest([]), [])
})

test('requests are read from messages when the runtime sends no history', () => {
  const message = (role: string, content: string, time: number, agent = 'orchestrator') => ({ time, type: 'message' as const, payload: { agent, role, content } })
  const out = requestsFromEvents([
    message('user', 'bir', 1), message('assistant', 'tamam', 2), message('user', 'alt ajana', 3, 'coder'),
    { time: 4, type: 'agent_idle', payload: { name: 'orchestrator' } }, message('user', 'iki', 5),
  ], 1000)
  assert.deepEqual(out.map(r => [r.task, r.status, r.start, r.end, r.summary]), [['bir', 'done', 2000, 5000, 'tamam'], ['iki', 'running', 6000, undefined, undefined]])
})
