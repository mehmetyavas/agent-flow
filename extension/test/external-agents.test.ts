import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  AgySource, ExternalAgentsWatcher, launchPattern, opencodeStep, parseAgy, type ExternalRun, type ExternalSource,
} from '../src/external-agents'
import type { AgentEvent } from '../src/protocol'

function setup() {
  let now = 1_000_000
  const events: AgentEvent[] = []
  const tabs: string[] = []
  const runs: ExternalRun[] = []
  const source: ExternalSource = { read: () => runs, dispose() {} }
  const watcher = new ExternalAgentsWatcher({
    emit: e => { events.push(e) },
    lifecycle: (type, id) => { tabs.push(`${type}:${id}`) },
    elapsed: () => 0, touch() {},
  }, [source], () => now)
  const run = (id: string, over: Partial<ExternalRun> = {}): ExternalRun => ({
    id, parentId: null, title: id, model: 'deepseek', createdAt: now, updatedAt: now, finished: false, tokens: 0, steps: [], ...over,
  })
  return { watcher, events, tabs, runs, run, advance: (ms: number) => { now += ms } }
}
const launch = (agent: string, command: string, toolUseId = agent): AgentEvent => ({
  time: 0, type: 'tool_call_start', sessionId: 'claude', payload: { agent, tool: 'Bash', toolUseId, args: command },
})
const end = (toolUseId: string, result = ''): AgentEvent => ({
  time: 0, type: 'tool_call_end', sessionId: 'claude', payload: { tool: 'Bash', toolUseId, result },
})
const spawns = (events: AgentEvent[]) => events.filter(e => e.type === 'agent_spawn').map(e => e.payload)

test('attaches a run under the Claude agent that launched it, and its sub-agent under the run', () => {
  const t = setup()
  t.watcher.observe(launch('lane-1', 'cd x && opencode run "do it"'))
  t.advance(2000)
  t.runs.push(t.run('parent01'), t.run('child02', { parentId: 'parent01' }))
  t.watcher.poll()
  const [a, b] = spawns(t.events)
  assert.equal(a.parent, 'lane-1')
  assert.equal(b.parent, a.name)
  assert.ok(t.events.every(e => e.sessionId === 'claude'))
  assert.deepEqual(t.tabs, [])
})

test('gives an unlinked run its own tab once the grace period is over', () => {
  const t = setup()
  t.runs.push(t.run('solo'))
  t.watcher.poll()
  assert.equal(t.events.length, 0)
  t.advance(9000)
  t.watcher.poll()
  assert.deepEqual(t.tabs, ['started:solo'])
  assert.equal(spawns(t.events)[0].isMain, true)
})

test('reports each tool state once, completes, and revives when work resumes', () => {
  const t = setup()
  t.watcher.observe(launch('orchestrator', 'opencode run x'))
  const r = t.run('r')
  t.runs.push(r)
  r.steps = [{ key: 't', kind: 'tool', tool: 'bash', status: 'running' }]
  t.watcher.poll(); t.watcher.poll()
  r.steps = [{ key: 't', kind: 'tool', tool: 'bash', status: 'done', output: 'ok' }]
  r.finished = true
  t.watcher.poll(); t.watcher.poll()
  r.finished = false
  t.watcher.poll()
  const types = t.events.map(e => e.type).filter(x => /tool|complete|agent_spawn/.test(x))
  assert.deepEqual(types, ['agent_spawn', 'tool_call_start', 'tool_call_end', 'agent_complete', 'agent_spawn'])
})

test('parallel launches: each run goes to its own launcher', () => {
  const t = setup()
  t.watcher.observe(launch('lane-1', 'opencode run "$(cat a.md)"'))
  t.advance(300)
  t.watcher.observe(launch('lane-2', 'opencode run "$(cat b.md)"'))
  t.advance(1500)
  const first = t.run('aaaa')
  t.advance(300)
  t.runs.push(first, t.run('bbbb'))
  t.watcher.poll()
  assert.deepEqual(spawns(t.events).map(p => p.parent), ['lane-1', 'lane-2'])
})

test('parallel launches: the prompt in the command beats launch order', () => {
  const t = setup()
  const say = (text: string) => [{ key: text, kind: 'message' as const, role: 'user' as const, text }]
  t.watcher.observe(launch('lane-1', 'opencode run "Sepet modülünü yaz"'))
  t.watcher.observe(launch('lane-2', 'opencode run "Ödeme modülünü yaz"'))
  t.runs.push(t.run('aaaa', { steps: say('Ödeme modülünü yaz') }), t.run('bbbb', { steps: say('Sepet modülünü yaz') }))
  t.watcher.poll()
  assert.deepEqual(spawns(t.events).map(p => p.parent), ['lane-2', 'lane-1'])
})

test('a launch stays open while its command runs and closes after it ends', () => {
  const t = setup()
  t.watcher.observe(launch('lane', 'for f in a b; do opencode run $f; done'))
  t.advance(120_000)
  t.runs.push(t.run('late'))
  t.watcher.poll()
  assert.equal(spawns(t.events)[0].parent, 'lane')
  t.watcher.observe(end('lane'))
  t.advance(10_000)
  t.runs.push(t.run('unrelated'))
  t.watcher.poll()
  t.advance(9000)
  t.watcher.poll()
  assert.deepEqual(t.tabs, ['started:unrelated'])
})

test('a background command returns at once but still owns the run', () => {
  const t = setup()
  t.watcher.observe(launch('lane', 'opencode run x'))
  t.watcher.observe(end('lane', 'Command running in background with ID: b1'))
  t.advance(20_000)
  t.runs.push(t.run('r'))
  t.watcher.poll()
  assert.equal(spawns(t.events)[0].parent, 'lane')
})

test('a run that stops writing without an end is closed', () => {
  const t = setup()
  t.watcher.observe(launch('lane', 'opencode run x'))
  t.runs.push(t.run('killed'))
  t.watcher.poll()
  t.runs.length = 0
  t.advance(11 * 60_000)
  t.watcher.poll(); t.watcher.poll()
  assert.equal(t.events.filter(e => e.type === 'agent_complete').length, 1)
})

test('launch pattern matches commands that start an agent, not mentions of it', () => {
  const p = launchPattern('kurye')
  for (const c of ['opencode run x', '/opt/homebrew/bin/opencode run', 'opencode --pure run x', 'cd a && agy -p "x"', '~/bin/evren.sh', 'bash "/x y/evren.sh" a'.replace('x y', 'xy'), 'A=1 timeout 60 opencode run x', 'for f in a; do opencode run $f; done', 'kurye 1']) assert.ok(p.test(c), c)
  for (const c of ['which opencode', 'grep -rn opencode docs', 'cat ~/.config/opencode/opencode.json', 'git commit -m "opencode eklendi"', 'opencode models', 'ls agy.d/x', 'echo legacyagy']) assert.ok(!p.test(c), c)
})

test('agy: a sub-agent is linked to the parent that created it', () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-agy-'))
  const write = (id: string, ...records: object[]) => {
    const dir = path.join(brain, id, '.system_generated', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'transcript_full.jsonl'), records.map(r => JSON.stringify(r)).join('\n'))
  }
  const created_at = '2026-12-21T18:45:52Z'
  try {
    write('a-child', { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', status: 'DONE', created_at })
    write('b-parent',
      { type: 'USER_INPUT', content: 'Keşif yap', created_at },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Araştırmacı' } }] },
      { type: 'GENERIC', source: 'MODEL', status: 'DONE', content: 'Created the following subagent:\n{ "conversationId":  "a-child" }' })
    const source = new AgySource(brain)
    for (const runs of [source.read(0), source.read(0)]) {
      assert.deepEqual(runs.map(r => [r.id, r.parentId, r.title]), [['b-parent', null, 'Keşif yap'], ['a-child', 'b-parent', 'Araştırmacı']])
    }
  } finally { fs.rmSync(brain, { recursive: true, force: true }) }
})

test('opencode: streaming assistant text waits until it is final', () => {
  assert.equal(opencodeStep('k', 'assistant', { type: 'text', text: 'yarım', time: {} }), null)
  assert.equal(opencodeStep('k', 'assistant', { type: 'text', text: 'tam', time: { end: 1 } })?.role, 'assistant')
  assert.equal(opencodeStep('k', 'user', { type: 'tool', tool: 'bash', state: { status: 'error', error: 'x' } })?.status, 'error')
})

test('agy: tool calls stay open until their result, a plain reply finishes the run', () => {
  const line = (o: object) => JSON.stringify(o)
  const lines = [
    line({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: '<USER_REQUEST>\nTest et\n</USER_REQUEST>', created_at: '2026-12-21T18:45:52Z' }),
    line({ step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', model: 'gemini-x', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
  ]
  const open = parseAgy('id', lines.join('\n'), 5)!
  assert.equal(open.title, 'Test et')
  assert.equal(open.finished, false)
  assert.equal(open.steps.at(-1)!.status, 'running')
  lines.push(
    line({ step_index: 2, type: 'GENERIC', source: 'MODEL', status: 'DONE', content: 'geçti' }),
    line({ step_index: 3, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'Bitti' }), '{"yarım')
  const done = parseAgy('id', lines.join('\n'), 5)!
  assert.equal(done.finished, true)
  assert.equal(done.steps.find(s => s.kind === 'tool')!.output, 'geçti')
})
