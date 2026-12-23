import { after, before, test } from 'node:test'
import { strict as assert } from 'node:assert'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import Module from 'node:module'

import type { Relay } from './relay'

// The relay reads ~/.claude at load time: point HOME at a scratch dir first
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-waiting-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-waiting-ws-')))
const projectDir = path.join(home, '.claude', 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'))
const registry = path.join(home, '.claude', 'sessions')
const HOUR_AGO = Date.now() - 3_600_000

type Message = { type: string; [key: string]: any }
let relay: Relay

function connect(): Message[] {
  const messages: Message[] = []
  const res = {
    writeHead: () => res,
    write: (chunk: string) => { messages.push(JSON.parse(chunk.replace(/^data: /, '').trim())); return true },
  } as unknown as http.ServerResponse
  relay.handleSSE(new EventEmitter() as unknown as http.IncomingMessage, res)
  return messages
}

const line = (content: string) => JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n'
const toolUse = (id: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } }) + '\n'
const transcript = (id: string) => path.join(projectDir, `${id}.jsonl`)
const listed = (): Message[] => connect().find(m => m.type === 'session-list')?.sessions ?? []

async function waitFor(check: () => boolean, timeoutMs = 8000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 50))
  }
}

before(async () => {
  fs.mkdirSync(projectDir, { recursive: true })
  fs.mkdirSync(registry, { recursive: true })
  for (const id of ['open-quiet', 'open-too', 'closed-quiet']) {
    fs.writeFileSync(transcript(id), line(`Task of ${id}`))
    fs.utimesSync(transcript(id), HOUR_AGO / 1000, HOUR_AGO / 1000)
  }
  // A sub-agent that stopped in the middle of a tool call
  const sub = path.join(projectDir, 'open-quiet', 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(sub, 'agent-x.jsonl'), toolUse('t1'))
  fs.writeFileSync(path.join(sub, 'agent-x.meta.json'), '{"description":"helper"}')
  fs.utimesSync(path.join(sub, 'agent-x.jsonl'), HOUR_AGO / 1000, HOUR_AGO / 1000)
  // Two programs that are surely running: this one and the one that started it
  fs.writeFileSync(path.join(registry, `${process.pid}.json`), '{"sessionId":"open-quiet"}')
  fs.writeFileSync(path.join(registry, `${process.ppid}.json`), '{"sessionId":"open-too"}')

  const shim = path.resolve(__dirname, 'vscode-shim.js')
  const M = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string }
  const original = M._resolveFilename
  M._resolveFilename = function (request: string, ...rest: unknown[]) {
    return request === 'vscode' ? shim : original.call(this, request, ...rest)
  }
  try {
    const { createRelay } = require('./relay') as typeof import('./relay')
    relay = await createRelay({ workspace, runtime: 'claude' })
  } finally { M._resolveFilename = original }
})

after(() => {
  relay.dispose()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(workspace, { recursive: true, force: true })
})

test('an open session is listed as waiting however long it has been quiet; a closed one is not', () => {
  const sessions = listed()
  assert.deepEqual(sessions.map(s => s.id).sort(), ['open-quiet', 'open-too'])
  for (const s of sessions) {
    assert.equal(s.waiting, true)
    assert.equal(s.status, 'active')
    assert.ok(Math.abs(s.lastActivityTime - HOUR_AGO) < 2000, 'keeps the time of its last work')
  }
})

/** What was last said of the helper's node */
const helperNow = () => connect().filter(m => m.type === 'agent-event-batch').flatMap(m => m.events)
  .filter((e: Message) => e.payload.name === 'helper' && ['agent_spawn', 'agent_dismiss'].includes(e.type))
  .sort((a: Message, b: Message) => a.time - b.time) // as the shared view does
  .at(-1)?.type

test('new work wakes it, and clients are told', async () => {
  assert.equal(helperNow(), 'agent_dismiss')
  const client = connect()
  fs.appendFileSync(transcript('open-quiet'), line('Go on'))
  await waitFor(() => client.some(m => m.type === 'session-started'))
  const { session } = client.find(m => m.type === 'session-started')!
  assert.equal(session.id, 'open-quiet')
  assert.equal(session.waiting, undefined)
  assert.equal(listed().find(s => s.id === 'open-quiet')?.waiting, undefined)
  assert.equal(listed().find(s => s.id === 'open-too')?.waiting, true)
})

test('its abandoned sub-agent is off the screen until it writes again', async () => {
  assert.equal(helperNow(), 'agent_dismiss')
  fs.appendFileSync(path.join(projectDir, 'open-quiet', 'subagents', 'agent-x.jsonl'), toolUse('t2'))
  await waitFor(() => helperNow() === 'agent_spawn')
})

test('closing its program ends it and takes it off the list', async () => {
  const client = connect()
  fs.rmSync(path.join(registry, `${process.ppid}.json`))
  await waitFor(() => client.some(m => m.type === 'session-ended' && m.sessionId === 'open-too'))
  assert.equal(listed().some(s => s.id === 'open-too'), false)
})
