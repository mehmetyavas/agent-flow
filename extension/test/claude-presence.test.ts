import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { ClaudePresence, openClaudeSessions } from '../src/claude-presence'

test('a session closes with its program, and only if it was seen open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-presence-'))
  fs.writeFileSync(path.join(dir, '1.json'), '{"sessionId":"a"}')
  fs.writeFileSync(path.join(dir, '2.json'), '{"sessionId":"b"}')
  fs.writeFileSync(path.join(dir, '1.x.key'), 'never read')
  const presence = new ClaudePresence()
  assert.deepEqual(presence.update(openClaudeSessions(dir, () => true)), [])
  assert.ok(presence.isOpen('a') && !presence.isOpen('c'))
  // The file can outlive the process
  assert.deepEqual(presence.update(openClaudeSessions(dir, pid => pid !== 1)), ['a'])
  assert.deepEqual(presence.update(openClaudeSessions(dir, pid => pid !== 1)), [])
  // An unreadable answer closes nothing
  fs.writeFileSync(path.join(dir, '2.json'), '{"sess')
  assert.deepEqual(presence.update(openClaudeSessions(dir, () => true)), [])
  assert.ok(presence.isOpen('b'))
})
