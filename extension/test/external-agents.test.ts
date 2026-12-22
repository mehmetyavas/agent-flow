import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  AgySource, ExternalAgentsWatcher, launchPattern, opencodeStep, parseAgy, type ExternalRun, type ExternalSource,
  runRequests,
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

test('a sub-agent of a run with its own tab shares the clock of that tab', () => {
  const t = setup()
  t.runs.push(t.run('solo'))
  t.advance(9000)
  t.watcher.poll()
  t.runs.push(t.run('child02', { parentId: 'solo' }))
  t.watcher.poll()
  const times = t.events.filter(e => e.type === 'agent_spawn').map(e => e.time)
  assert.deepEqual(times, [9, 9])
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

/** One agy conversation on disk, its process faked through the probe */
async function agy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-agy-'))
  const logs = path.join(root, 'brain', 'c1', '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true })
  fs.mkdirSync(path.join(root, 'presence'))
  fs.writeFileSync(path.join(root, 'presence', 'c1.lock'), '')
  let now = Date.now()
  const created_at = new Date(now - 4000).toISOString()
  fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), [
    { type: 'USER_INPUT', content: 'selam', created_at },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'merhaba' },
  ].map(r => JSON.stringify(r)).join('\n'))
  const state = { answer: new Set([path.join(root, 'presence', 'c1.lock')]) as Set<string> | null }
  const events: AgentEvent[] = []
  const tabs: string[] = []
  const source = new AgySource(path.join(root, 'brain'), async () => state.answer, () => now)
  const watcher = new ExternalAgentsWatcher({
    emit: e => { events.push(e) },
    lifecycle: type => { tabs.push(type) },
    elapsed: () => 0, touch() {},
  }, [source], () => now)
  const tick = async (ms = 6000) => {
    now += ms
    for (let i = 0; i < 2; i++) { watcher.poll(); await new Promise(r => setImmediate(r)) }
  }
  const count = (type: string) => events.filter(e => e.type === type).length
  return { watcher, state, events, tabs, tick, count, done: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('agy: an open session waits idle past the inactivity limit, and ends with its process', async () => {
  const t = await agy()
  try {
    await t.tick(0)
    await t.tick(20 * 60_000)
    assert.deepEqual(t.tabs, ['started'])
    assert.equal(t.count('agent_complete'), 0)
    assert.equal(t.count('agent_idle'), 1)
    assert.equal(t.watcher.getActiveSessions()[0].status, 'active')
    t.state.answer = new Set()
    await t.tick()
    await t.tick()
    assert.deepEqual(t.tabs, ['started', 'ended'])
    assert.equal(t.count('agent_complete'), 1)
  } finally { t.done() }
})

test('agy: a failing probe leaves the reply ending the session', async () => {
  const t = await agy()
  try {
    t.state.answer = null
    await t.tick(0)
    assert.deepEqual(t.tabs, ['started', 'ended'])
    assert.equal(t.count('agent_idle'), 0)
  } finally { t.done() }
})

test('agy: a run launched by Claude completes with its reply though its process is still up', async () => {
  const t = await agy()
  try {
    t.watcher.observe(launch('lane', 'agy -p "selam"'))
    await t.tick(0)
    assert.equal(spawns(t.events)[0].parent, 'lane')
    assert.equal(t.count('agent_complete'), 1)
    assert.equal(t.count('agent_idle'), 0)
    assert.deepEqual(t.tabs, [])
  } finally { t.done() }
})

test('agy: reads every app, keeps their sub-agents apart, lists only recent or seen conversations', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-apps-'))
  const brains = ['antigravity-cli', 'antigravity', 'antigravity-ide', 'missing'].map(a => path.join(home, a, 'brain'))
  const write = (app: number, id: string, ...records: object[]) => {
    const dir = path.join(brains[app], id, '.system_generated', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'transcript_full.jsonl')
    fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n'))
    return file
  }
  const ask = (content: string) => ({ type: 'USER_INPUT', content })
  try {
    write(0, 'cli', ask('bir'),
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Kaşif' } }] },
      { type: 'GENERIC', source: 'MODEL', content: '{ "conversationId": "child" }' })
    write(0, 'child', ask('alt'))
    write(1, 'app', ask('iki'))
    write(2, 'ide', { type: 'CONVERSATION_HISTORY', source: 'SYSTEM' }, ask('üç'))
    const old = write(1, 'old', ask('eski'))
    fs.utimesSync(old, 1000, 1000)
    fs.mkdirSync(path.join(home, 'antigravity', 'presence'))
    const locks = ['app', 'old'].map(id => path.join(home, 'antigravity', 'presence', `${id}.lock`))
    for (const l of locks) fs.writeFileSync(l, '')
    const source = new AgySource(brains, async () => new Set(locks))
    source.read(Date.now() - 60_000)
    await new Promise(r => setImmediate(r))
    const runs = source.read(Date.now() - 60_000)
    assert.deepEqual(runs.map(r => r.id).sort(), ['app', 'child', 'cli', 'ide'])
    assert.equal(runs.find(r => r.id === 'child')!.parentId, 'cli')
    assert.deepEqual(runs.filter(r => r.live).map(r => r.id), ['app'])
    // Seen moving once: it stays while open, however long it is silent
    assert.deepEqual(source.read(Date.now() + 60_000).map(r => r.id), ['app'])
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('agy: a terminal session left open is listed however old, a closed one is not', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-'))
  const app = path.join(home, 'antigravity-cli')
  fs.mkdirSync(path.join(app, 'presence'), { recursive: true })
  const locks = ['open', 'shut'].map(id => {
    const dir = path.join(app, 'brain', id, '.system_generated', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'transcript_full.jsonl')
    fs.writeFileSync(file, JSON.stringify({ type: 'USER_INPUT', content: id }))
    fs.utimesSync(file, 1000, 1000)
    const lock = path.join(app, 'presence', `${id}.lock`)
    fs.writeFileSync(lock, '')
    return lock
  })
  try {
    const source = new AgySource(path.join(app, 'brain'), async () => new Set([locks[0]]))
    source.read(Date.now() - 60_000)
    await new Promise(r => setImmediate(r))
    assert.deepEqual(source.read(Date.now() - 60_000).map(r => [r.id, r.live]), [['open', true]])
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('agy: a voice turn is named after what the user said', () => {
  const content = '<USER_REQUEST>\n<voice_instructions>\nWith <talker_agent_context>, a voice talks.\n</voice_instructions>\n'
    + '<talker_agent_context>\n[t] user: "Selam kanka."\n[t] talker: "Selam!"\n</talker_agent_context>\n</USER_REQUEST>'
  const run = parseAgy('id', JSON.stringify({ type: 'USER_INPUT', content }), 5)!
  assert.equal(run.title, 'Selam kanka.')
  assert.equal(run.steps[0].text, 'Selam kanka.')
})

test('a run tells what it was asked and the last answer to each', () => {
  const step = (key: string, role: 'user' | 'assistant', text: string, at: number) => ({ key, kind: 'message' as const, role, text, at })
  const run = {
    id: 'r', parentId: null, title: 't', model: null, createdAt: 1, updatedAt: 90, finished: false, tokens: 0,
    steps: [step('1', 'user', 'bir', 10), step('2', 'assistant', 'ara', 20), step('3', 'assistant', 'son', 30), step('4', 'user', 'iki', 40)],
  }
  const rows = (finished: boolean) => runRequests({ ...run, finished }).map(j => [j.task, j.status, j.start, j.end, j.summary])
  assert.deepEqual(rows(false), [['bir', 'done', 10, 30, 'son'], ['iki', 'running', 40, undefined, undefined]])
  assert.deepEqual(rows(true)[1], ['iki', 'done', 40, 90, undefined])
})
