import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { isSessionBusy } from '../src/permission-detection'

test('reads the busy state of a session from the Claude Code registry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-registry-'))
  try {
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ sessionId: 'a', status: 'busy' }))
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ sessionId: 'b', status: 'idle' }))
    fs.writeFileSync(path.join(dir, '3.json'), '{yarim')
    assert.equal(isSessionBusy('a', dir), true)
    assert.equal(isSessionBusy('b', dir), false)
    assert.equal(isSessionBusy('yok', dir), false)
    assert.equal(isSessionBusy('a', path.join(dir, 'yok')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
