import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  AgySource, ClaudeIdleSource, ExternalAgentsWatcher, OpencodeSource, type ExternalSource,
} from '../src/external-agents'
import { interactiveAgents, openPaths, ProcessTable, type LiveProcess } from '../src/live-processes'
import type { AgentEvent } from '../src/protocol'

const tick = () => new Promise(r => setImmediate(r))

function watch(sources: ExternalSource[], now: () => number) {
  const events: AgentEvent[] = []
  const tabs: string[] = []
  const watcher = new ExternalAgentsWatcher({
    emit: e => { events.push(e) },
    lifecycle: (type, id, label) => { tabs.push(`${type}:${id}:${label}`) },
    elapsed: () => 0, touch() {},
  }, sources, now)
  const last = (...types: string[]) => events.filter(e => types.includes(e.type)).at(-1)?.type
  return { watcher, events, tabs, state: () => last('agent_spawn', 'agent_idle', 'agent_complete', 'message') }
}

/** A process table whose answer the test sets */
function table(now: () => number) {
  const answer: { processes: LiveProcess[] | null } = { processes: [] }
  const processes = new ProcessTable(async () => answer.processes, now)
  return { answer, processes }
}

test('only programs in a terminal, running interactively, count', () => {
  const ps = [
    '  101 ttys000 04:37 opencode',
    '  102 ttys001 01-02:03:04 /Users/x/.local/bin/agy --dangerously-skip-permissions',
    '  103 ttys002 00:05 opencode run do it',
    '  104 ttys002 00:05 opencode serve --port 1',
    '  105 ??      00:05 agy',
    '  106 ttys003 00:05 agy -p hi',
    '  107 ttys003 00:05 vim agy',
  ].join('\n')
  const found = interactiveAgents(ps, 1_000_000_000)
  assert.deepEqual(found.map(p => [p.pid, p.kind]), [[101, 'opencode'], [102, 'agy']])
  assert.equal(found[0].startedAt, 1_000_000_000 - 277_000)
  assert.equal(found[1].startedAt, 1_000_000_000 - 93_784_000)

  const paths = openPaths('p102\nfcwd\nn/w\nf7\nn/h/.gemini/antigravity-cli/presence/c-1.lock\nf8\nn/h/.gemini/antigravity/presence/app.lock\n')
  assert.deepEqual(paths.get(102), { cwd: '/w', conversations: ['c-1'] })
})

test('a failed scan keeps the last answer for a while', async () => {
  let now = 0
  const { answer, processes } = table(() => now)
  const step = async () => { processes.list('agy'); await tick(); now += 6000; return processes.list('agy').length }
  answer.processes = [{ pid: 1, kind: 'agy', cwd: '/w', startedAt: 0, conversations: [] }]
  assert.equal(await step(), 1)
  answer.processes = null
  assert.equal(await step(), 1)
  for (let i = 0; i < 8; i++) await step()
  assert.equal(processes.list('agy').length, 0)
})

const sqlite = (() => { try { return require('node:sqlite') as { DatabaseSync: new (f: string) => { exec(sql: string): void; close(): void } } } catch { return null } })()

test('opencode: one tab from opening to closing, alive between replies, renamed with its title', { skip: !sqlite }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-oc-'))
  const file = path.join(root, 'opencode.db')
  const db = new sqlite!.DatabaseSync(file)
  db.exec(`CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT, session_id TEXT, message_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)`)
  let now = 10_000_000
  const { answer, processes } = table(() => now)
  const source = new OpencodeSource(file, processes)
  const t = watch([source], () => now)
  const step = async () => { now += 6000; t.watcher.poll(); await tick(); t.watcher.poll() }
  try {
    answer.processes = [{ pid: 7, kind: 'opencode', cwd: '/w', startedAt: now, conversations: [] }]
    await step()
    assert.deepEqual(t.tabs, ['started:opencode-pid-7:opencode'])
    assert.equal(t.state(), 'agent_idle')
    assert.equal(t.events[0].payload.cwd, '/w')
    assert.equal(t.events[0].payload.client, 'opencode')

    db.exec(`INSERT INTO session VALUES ('ses_1', NULL, '/w', 'New session - x', NULL, ${now}, ${now});
      INSERT INTO message VALUES ('m1', 'ses_1', ${now}, ${now}, '{"role":"user"}');
      INSERT INTO part VALUES ('p1', 'ses_1', 'm1', ${now}, ${now}, '{"type":"text","text":"selam"}')`)
    await step()
    db.exec(`INSERT INTO message VALUES ('m2', 'ses_1', ${now}, ${now}, '{"role":"assistant","finish":"stop","time":{"completed":1}}');
      INSERT INTO part VALUES ('p2', 'ses_1', 'm2', ${now}, ${now}, '{"type":"text","text":"merhaba","time":{"end":1}}');
      UPDATE session SET title = 'Quick check-in', time_updated = ${now}`)
    await step()
    assert.equal(t.state(), 'agent_idle')
    assert.ok(t.events.every(e => e.sessionId === 'opencode-pid-7'))
    assert.ok(t.events.some(e => e.type === 'agent_spawn' && e.payload.runId === 'ses_1'))
    assert.equal(t.tabs.at(-1), 'updated:opencode-pid-7:Quick check-in')
    assert.equal(t.tabs.filter(x => x.startsWith('started')).length, 1)
    assert.deepEqual(t.watcher.getActiveSessions().map(s => [s.id, s.status]), [['opencode-pid-7', 'active']])

    answer.processes = []
    await step()
    assert.equal(t.state(), 'agent_complete')
    await step()
    assert.deepEqual(t.watcher.getActiveSessions().map(s => s.status), ['completed'])
  } finally {
    source.dispose()
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('opencode: a quiet session stays while its program is open', { skip: !sqlite }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'af-quiet-'))
  const file = path.join(root, 'opencode.db')
  const db = new sqlite!.DatabaseSync(file)
  db.exec(`CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, title TEXT, model TEXT, time_created INT, time_updated INT);
    CREATE TABLE message (id TEXT, session_id TEXT, data TEXT, time_created INT, time_updated INT);
    CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT, time_created INT, time_updated INT);
    INSERT INTO session VALUES ('ses_a', NULL, '/w', 'Quiet', NULL, 200, 300), ('ses_b', NULL, '/other', 'Else', NULL, 200, 300)`)
  db.close()
  const { answer, processes } = table(() => 0)
  answer.processes = [{ pid: 7, kind: 'opencode', cwd: '/w', startedAt: 100, conversations: [] }]
  processes.list('opencode'); await tick()
  const source = new OpencodeSource(file, processes)
  assert.deepEqual(source.read(9 * 3600_000).filter(r => !r.placeholder).map(r => r.title), ['Quiet'])
  source.dispose()
})

test('opencode: two programs in one folder never share a run', () => {
  let now = 10_000_000
  const runs: import('../src/external-agents').ExternalRun[] = []
  const base = { parentId: null, model: null, tokens: 0, steps: [], slot: 'opencode:/w' }
  const open = (id: string, at: number) => ({ ...base, id, title: 'opencode', createdAt: at, updatedAt: at, finished: true, live: true, placeholder: true })
  runs.push(open('pid-1', now), open('pid-2', now + 1))
  const t = watch([{ read: () => runs, dispose() {} }], () => now)
  t.watcher.poll()
  now += 10_000
  runs.push({ ...base, id: 's1', title: 'bir', createdAt: now, updatedAt: now, finished: false })
  t.watcher.poll()
  now += 10_000
  runs.push({ ...base, id: 's2', title: 'iki', createdAt: now, updatedAt: now, finished: false })
  t.watcher.poll()
  assert.deepEqual(t.watcher.getActiveSessions().map(s => [s.id, s.label]).sort(), [['pid-1', 'iki'], ['pid-2', 'bir']])
})

test('agy: open before the first message, same tab after it, and a silent probe changes nothing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-agy-'))
  const app = path.join(root, 'antigravity-cli')
  const brain = path.join(app, 'brain')
  const logs = path.join(brain, 'c1', '.system_generated', 'logs')
  const lock = path.join(app, 'presence', 'c1.lock')
  fs.mkdirSync(brain, { recursive: true })
  fs.mkdirSync(path.join(app, 'presence'))
  fs.writeFileSync(lock, '')
  let now = Date.now()
  const { answer, processes } = table(() => now)
  const probe = { answer: new Set([lock]) as Set<string> | null }
  const t = watch([new AgySource(brain, async () => probe.answer, () => now, processes)], () => now)
  const step = async () => { now += 6000; for (let i = 0; i < 2; i++) { t.watcher.poll(); await tick() } }
  try {
    answer.processes = [{ pid: 9, kind: 'agy', cwd: '/w', startedAt: now, conversations: ['c1'] }]
    await step()
    assert.deepEqual(t.tabs, ['started:c1:agy'])
    assert.equal(t.state(), 'agent_idle')

    fs.mkdirSync(logs, { recursive: true })
    fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), [
      { type: 'USER_INPUT', content: 'selam', created_at: new Date(now).toISOString() },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'merhaba' },
    ].map(r => JSON.stringify(r)).join('\n'))
    probe.answer = null
    answer.processes = null
    await step()
    await step()
    assert.deepEqual(t.tabs, ['started:c1:agy', 'updated:c1:selam'])
    assert.equal(t.state(), 'agent_idle')

    answer.processes = []
    probe.answer = new Set()
    await step()
    await step()
    assert.equal(t.state(), 'agent_complete')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('claude: an open session without a transcript waits, then hands its tab over silently', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-claude-'))
  fs.mkdirSync(path.join(home, 'sessions'))
  const session = (pid: number, over: object = {}) => fs.writeFileSync(path.join(home, 'sessions', `${pid}.json`),
    JSON.stringify({ pid, sessionId: `s${pid}`, cwd: '/work/sub', kind: 'interactive', entrypoint: 'cli', ...over }))
  session(1)
  session(2, { cwd: '/elsewhere' })
  session(3, { kind: 'other' })
  session(4)
  fs.writeFileSync(path.join(home, 'sessions', '1.abc.key'), 'secret')
  const source = new ClaudeIdleSource('/work', home, pid => pid !== 4, 'darwin')
  const t = watch([source], () => 1_000_000)
  try {
    t.watcher.poll()
    assert.deepEqual(t.tabs, ['started:s1:Claude'])
    assert.equal(t.state(), 'agent_idle')

    fs.mkdirSync(path.join(home, 'projects', '-work-sub'), { recursive: true })
    fs.writeFileSync(path.join(home, 'projects', '-work-sub', 's1.jsonl'), '')
    const before = t.events.length
    t.watcher.poll()
    t.watcher.poll()
    assert.equal(t.events.length, before)
    assert.deepEqual(t.watcher.getActiveSessions(), [])
    assert.deepEqual(new ClaudeIdleSource('/work', home, () => true, 'win32').read(), [])
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})
