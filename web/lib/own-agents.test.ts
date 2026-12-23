import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { ALL_SESSIONS, scopedId } from './all-sessions'
import { dropOutcome, filterTasks, ownAgentAt, taskJob, type OwnAgent, type Task } from './own-agents'

const agent = (over: Partial<OwnAgent> = {}): OwnAgent =>
  ({ id: 's1', title: 'P', cwd: '/p', activity: 'idle', queue: [], cols: 80, rows: 30, ...over })
const task = (over: Partial<Task> = {}): Task =>
  ({ id: 'X-1', project: 'İşler', section: 'Bölüm', text: 'Giriş ekranı', state: 'todo', plane: 'X-1', file: '/g.md', line: 3, ...over })

test('a node leads to the agent that runs its session', () => {
  assert.equal(ownAgentAt([agent()], scopedId('s1', 'alt'), ALL_SESSIONS)?.id, 's1')
  assert.equal(ownAgentAt([agent()], 'main', 's1')?.id, 's1')
  assert.equal(ownAgentAt([agent()], scopedId('s2', 'main'), ALL_SESSIONS), undefined)
  assert.equal(ownAgentAt([agent({ activity: 'exited' })], scopedId('s1', 'main'), ALL_SESSIONS), undefined)
})

test('a free agent starts, a busy one asks', () => {
  assert.equal(dropOutcome('n', agent()), 'start')
  assert.equal(dropOutcome('n', agent({ activity: 'busy' })), 'ask')
  assert.equal(dropOutcome('n', agent({ queue: [{ id: '1', label: 'a', text: 'a' }] })), 'ask')
  assert.equal(dropOutcome('n', undefined), 'foreign')
  assert.equal(dropOutcome(null, undefined), 'new')
})

test('tasks are found in Turkish, and say where they come from', () => {
  assert.equal(filterTasks([task()], '', 'GİRİŞ işler').length, 1)
  assert.equal(filterTasks([task()], 'Başka', '').length, 0)
  assert.match(taskJob(task()).text, /İşler › Bölüm › X-1[\s\S]*Giriş ekranı[\s\S]*\/g\.md:3/)
})
