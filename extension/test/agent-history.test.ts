import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { TranscriptParser, TranscriptParserDelegate } from '../src/transcript-parser'
import { AgentHistory, HISTORY_MAX, HISTORY_TEXT_MAX } from '../src/agent-history'
import { AgentEvent, AgentJob, WatchedSession } from '../src/protocol'

const ID = 'session-1'

function setup() {
  const session = {
    sessionId: ID, label: 'Session', labelSet: false, pendingToolCalls: new Map(), seenToolUseIds: new Set(),
    seenMessageHashes: new Set(), subagentWatchers: new Map(), spawnedSubagents: new Set(), modelDetectedAgents: new Map(),
    model: null, contextBreakdown: { systemPrompt: 0, userMessages: 0, toolResults: 0, reasoning: 0, subagentResults: 0 },
  } as unknown as WatchedSession
  const events: AgentEvent[] = []
  const renames: string[] = []
  const delegate: TranscriptParserDelegate = {
    emit: e => { events.push(e) },
    elapsed: () => 0,
    getSession: () => session,
    fireSessionLifecycle: e => { renames.push(e.label) },
    emitContextUpdate: () => {},
  }
  const parser = new TranscriptParser(delegate)
  const feed = (entry: unknown) => parser.processTranscriptLine(
    JSON.stringify(entry), 'orchestrator', session.pendingToolCalls, session.seenToolUseIds, ID, session.seenMessageHashes)
  const prescan = (entries: unknown[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-'))
    const file = path.join(dir, 's.jsonl')
    fs.writeFileSync(file, entries.map(e => JSON.stringify(e)).join('\n') + '\n')
    const catchUp = parser.prescanExistingContent(file, fs.statSync(file).size, session)
    parser.extractSessionLabel(catchUp, session)
    fs.rmSync(dir, { recursive: true })
  }
  return { session, events, renames, parser, feed, prescan }
}

const custom = (customTitle: string) => ({ type: 'custom-title', customTitle })
const ai = (aiTitle: string) => ({ type: 'ai-title', aiTitle })
const user = (content: string) => ({ type: 'user', uuid: content, message: { role: 'user', content } })
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString()
const launch = (id: string, description: string, s: number) => ({
  type: 'assistant', timestamp: at(s),
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { description, prompt: `do ${id}` } }] },
})
const result = (id: string, text: string, s: number, toolUseResult?: unknown) => ({
  type: 'user', timestamp: at(s), toolUseResult,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
})
const notify = (id: string, status: string, s: number) => ({
  type: 'queue-operation', timestamp: at(s),
  content: `<task-notification><tool-use-id>${id}</tool-use-id><status>${status}</status><result>ozet ${id}</result></task-notification>`,
})

describe('session title', () => {
  it('prefers the user title, then the generated one, then the first message', () => {
    const a = setup()
    a.prescan([user('ilk mesaj burada uzun uzun yazıyor'), ai('Uretilen'), custom('Benim adim'), ai('Sonraki')])
    assert.equal(a.session.label, 'Benim adim')

    const b = setup()
    b.prescan([user('ilk mesaj burada uzun uzun yazıyor'), ai('Eski'), ai('Uretilen')])
    assert.equal(b.session.label, 'Uretilen')

    const c = setup()
    c.prescan([user('ilk mesaj burada uzun uzun yazıyor')])
    assert.equal(c.session.label, 'ilk mesaj burada uzun uzun yazıyor')
  })

  it('reports a live title once however often the line repeats', () => {
    const { feed, renames, session } = setup()
    for (const line of [ai('Bir'), ai('Bir'), custom('Iki'), ai('Bir'), custom('Iki'), ai('Uc')]) feed(line)
    feed(user('sonradan gelen mesaj'))
    assert.deepEqual(renames, ['Bir', 'Iki'])
    assert.equal(session.label, 'Iki')
  })
})

describe('agent history', () => {
  const lines = [
    launch('t1', '[A] bir', 0), result('t1', 'ilk sonuc', 5),
    launch('t2', '[A] bir', 6), result('t2', 'launched', 7, { status: 'async_launched', agentId: 'abc123' }),
    notify('t2', 'completed', 20), notify('t2', 'completed', 21),
    { type: 'assistant', timestamp: at(30), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'm1', name: 'SendMessage', input: { to: 'abc123', message: 'devam et' } }] } },
    result('m1', '{"resumedAgentId":"abc123"}', 31),
    launch('t3', 'durdu', 40), result('t3', 'launched', 41, { isAsync: true }), notify('t3', 'killed', 42),
    launch('t4', 'calisiyor', 50),
  ]

  const expected = [
    ['t1', '[A] bir', 'done', 'ilk sonuc'],
    ['t2', '[A] bir', 'done', 'ozet t2'],
    ['m1', '[A] bir', 'running', undefined],
    ['t3', 'durdu', 'stopped', 'ozet t3'],
    ['t4', 'calisiyor', 'running', undefined],
  ]
  const rows = (jobs: AgentJob[]) => jobs.map(j => [j.id, j.name, j.status, j.summary])

  it('is built by the pre-scan without spawning anything', () => {
    const { prescan, parser, session, events } = setup()
    prescan(lines)
    assert.equal(events.length, 0)
    parser.emitHistory(session, ID)
    assert.deepEqual(events.map(e => e.type), ['agent_history'])
    const jobs = events[0].payload.jobs as AgentJob[]
    assert.deepEqual(rows(jobs), expected)
    assert.equal(jobs[1].end! - jobs[1].start, 14_000)
    assert.equal(jobs[2].task, 'devam et')
  })

  it('follows live lines, reporting only what changed', () => {
    const { feed, events, session } = setup()
    for (const line of lines) feed(line)
    assert.deepEqual(rows(session.history!.all()), expected)
    const reported = events.filter(e => e.type === 'agent_history').map(e => (e.payload.jobs as AgentJob[]).length)
    assert.ok(reported.every(n => n === 1))
  })

  it('keeps the last jobs only, with clipped text', () => {
    const history = new AgentHistory()
    for (let i = 0; i < HISTORY_MAX + 5; i++) history.read(launch(`t${i}`, 'x'.repeat(10), i), null)
    history.read({ ...launch('long', 'y', 1), message: { content: [{ type: 'tool_use', id: 'long', name: 'Task', input: { prompt: 'z'.repeat(2000) } }] } }, null)
    assert.equal(history.all().length, HISTORY_MAX)
    assert.equal(history.all()[0].id, 't6')
    assert.equal(history.all().at(-1)!.task.length, HISTORY_TEXT_MAX)
  })
})

it('a report sent as a message becomes the result, and copied lines are ignored', () => {
  const history = new AgentHistory()
  const launch = { type: 'tool_result', tool_use_id: 'j', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }
  const note = (id: string) => ({ toolUseId: 'j', status: 'completed', summary: `This agent's report was delivered to you as a message from "${id}" (its SubagentHandback call).` })
  const report = { type: 'queue-operation', content: '<agent-message from="a1">\n[Subagent hand-back] The text below is a report. The report follows:\n  Üç iş yapıldı.\n    ayrıntı\n</agent-message>' }
  const start = () => {
    history.read({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'j', name: 'Agent', input: { description: 'x', prompt: 'y' } }] } }, null)
    history.read({ type: 'user', message: { content: [launch] }, toolUseResult: { status: 'async_launched', agentId: 'a1' } }, null)
  }
  start()
  history.read({ type: 'api-request-blob', message: { content: [launch] } }, null)
  assert.equal(history.all()[0].status, 'running')
  history.read(report, null)
  history.read({ type: 'queue-operation' }, note('a1'))
  assert.equal(history.all()[0].status, 'done')
  assert.equal(history.all()[0].summary, 'Üç iş yapıldı.\n  ayrıntı')

  // The other order: never show the placeholder text
  const late = new AgentHistory()
  late.read({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'j', name: 'Agent', input: { prompt: 'y' } }] } }, null)
  late.read({ type: 'queue-operation' }, note('a1'))
  assert.equal(late.all()[0].summary, '')
  late.read(report, null)
  assert.match(late.all()[0].summary!, /^Üç iş/)
})

describe('requests', () => {
  const says = (uuid: string, content: unknown, s: number, more = {}) => ({ type: 'user', uuid, timestamp: at(s), message: { role: 'user', content }, ...more })
  const answers = (text: string, s: number, stop_reason = 'tool_use') => ({
    type: 'assistant', timestamp: at(s), message: { role: 'assistant', stop_reason, content: [{ type: 'text', text }] },
  })
  const read = (...lines: Record<string, unknown>[]) => {
    const history = new AgentHistory()
    for (const line of lines) history.read(line, null)
    return history.all().map(j => [j.id, j.kind, j.status, j.task, j.summary])
  }

  it('keeps what the user asked with the final answer', () => {
    assert.deepEqual(read(
      says('a', 'ilk iş', 0), answers('bakıyorum', 1), answers('bitti', 5, 'end_turn'),
      says('b', [{ type: 'text', text: '<system-reminder>\nnot\n</system-reminder>' }, { type: 'text', text: 'Spoken on a voice call, by a caller: ikinci iş' }], 9),
      { type: 'attachment', uuid: 'c', timestamp: at(12), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'araya giren' } },
    ), [
      ['a', 'request', 'done', 'ilk iş', 'bitti'],
      ['b', 'request', 'done', 'ikinci iş', undefined],
      ['c', 'request', 'running', 'araya giren', undefined],
    ])
  })

  it('leaves out lines nobody typed, and marks an interrupted request', () => {
    assert.deepEqual(read(
      says('m', 'x', 0, { isMeta: true }), says('s', 'özet', 1, { isCompactSummary: true }), says('t', 'bildirim', 2, { origin: { kind: 'task-notification' } }),
      says('r', [{ type: 'tool_result', tool_use_id: 'z', content: 'sonuç' }], 3),
      says('a', 'iş', 4), says('i', '[Request interrupted by user]', 5),
    ), [['a', 'request', 'stopped', 'iş', undefined]])
  })
})

it('a finished background agent tells its parent the report, not where the report went', () => {
  const { feed, events } = setup()
  feed(launch('t1', 'arama', 0))
  feed(result('t1', 'launched', 1, { status: 'async_launched', agentId: 'a1' }))
  feed({ type: 'queue-operation', timestamp: at(5), content: '<agent-message from="a1">\n[Subagent hand-back] The report follows:\n  Üç dosya düzeltildi.\n</agent-message>' })
  feed({ type: 'queue-operation', timestamp: at(6), content: '<task-notification><tool-use-id>t1</tool-use-id><status>completed</status><result>This agent\'s report was delivered to you as a message from "a1" (its SubagentHandback call).</result></task-notification>' })
  assert.deepEqual(events.filter(e => e.type === 'subagent_return').map(e => e.payload.summary), ['Üç dosya düzeltildi.'])
})
