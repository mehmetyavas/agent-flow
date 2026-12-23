import { hostApp } from './front'
import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { isAllowed, KEY_HEADER } from './api'
import { imageType } from './images'
import { JobQueue } from './job-queue'
import { parseTasks } from './tasks'
import { isPage } from '../static'
import { agentEnv, asKeys, asPaste } from './terminals'

test('open checklist items become tasks, as they read', () => {
  const tasks = parseTasks([
    '## Açık [[not|işler]]', '- [ ] **Bir** `iş` <!-- plane:DEMO-12 -->', '  - [ ] alt iş',
    '- [x] biten', '- [~] süren', '```', '- [ ] örnek', '```', '- [!] takılan',
  ].join('\n'), 'P', '/p.md')
  assert.deepEqual(tasks.map(t => [t.id, t.section, t.text, t.state, t.line]), [
    ['DEMO-12', 'Açık işler', 'Bir iş', 'todo', 2],
    ['P:süren', 'Açık işler', 'süren', 'doing', 5],
    ['P:takılan', 'Açık işler', 'takılan', 'blocked', 9],
  ])
})

test('a queued job leaves only once the agent has finished the one before it', () => {
  const sent: string[] = []
  const queue = new JobQueue(t => sent.push(t))
  queue.add({ label: 'a', text: 'a' }); queue.add({ label: 'b', text: 'b' })
  queue.tick(false, 0); assert.deepEqual(sent, [])
  queue.tick(true, 1000); assert.deepEqual(sent, ['a'])
  queue.tick(true, 2000); assert.deepEqual(sent, ['a'], 'not yet seen working on a')
  queue.tick(false, 3000); queue.tick(true, 4000)
  assert.deepEqual(sent, ['a', 'b'])
})

test('a removed job is never sent', () => {
  const sent: string[] = []
  const queue = new JobQueue(t => sent.push(t))
  const job = queue.add({ label: 'a', text: 'a' })
  assert.ok(queue.remove(job.id)); assert.ok(!queue.remove(job.id))
  queue.tick(true); assert.deepEqual(sent, [])
})

test('text cannot break out of the paste it is sent as', () => {
  assert.equal(asPaste('a\r\nb\u001b[201~\u0003c'), '\u001b[200~a\nb[201~c\u001b[201~')
})

test('only real pictures are taken, whatever they are called', () => {
  assert.equal(imageType(Buffer.from('89504e470d0a1a0a00', 'hex')), 'png')
  assert.equal(imageType(Buffer.from('ffd8ffe0', 'hex')), 'jpg')
  assert.equal(imageType(Buffer.from('GIF89a..')), 'gif')
  assert.equal(imageType(Buffer.from('RIFF0000WEBPVP8 ')), 'webp')
  assert.equal(imageType(Buffer.from('<svg onload=x>')), undefined)
  assert.equal(imageType(Buffer.alloc(0)), undefined)
})

test('typed text keeps its lines in one message', () => {
  assert.deepEqual(asKeys(' a\r\nb\u0003\n'), ['a\n', 'b'])
})

test('the session that started the app leaves no trace in the agent environment', () => {
  assert.deepEqual(agentEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_X: '1', AGENT_FLOW_TELEMETRY: 'false' }), { PATH: '/bin' })
})

test('only the page of this process gets through', () => {
  const ok = { host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001', [KEY_HEADER]: 'k' }
  assert.ok(isAllowed(ok, 'k'))
  assert.ok(!isAllowed({ ...ok, [KEY_HEADER]: 'x' }, 'k'))
  assert.ok(!isAllowed({ host: ok.host }, 'k'))
  assert.ok(!isAllowed({ ...ok, origin: 'http://evil.example' }, 'k'))
  assert.ok(!isAllowed({ ...ok, origin: 'null' }, 'k'))
  assert.ok(!isAllowed({ ...ok, host: 'evil.example', origin: 'http://evil.example' }, 'k'))
})

test('an agent address opens the page; files and other paths do not', () => {
  for (const url of ['/', '/?x=1', '/index.html', '/kur-bakalim-1234abcd']) assert.ok(isPage(url), url)
  for (const url of ['/index.js', '/a/b', '/../x', '/favicon.ico']) assert.ok(!isPage(url), url)
})

test('a session is traced to the outermost app it runs in', () => {
  const ps = '  1  0 /sbin/launchd\n 10  1 /Applications/Big App.app/Contents/MacOS/Big\n 11 10 /bin/zsh\n 12 11 /x/claude.app/Contents/MacOS/claude\n 20 1 node'
  assert.equal(hostApp(ps, 12), '/Applications/Big App.app')
  assert.equal(hostApp(ps, 20), null)
})
