import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { resumeCommand } from './resume-command'

test('each client continues its session its own way, from its folder', () => {
  assert.equal(resumeCommand('claude', 'ab-12', "/a/it's here"), "cd '/a/it'\\''s here' && claude --resume ab-12")
  assert.equal(resumeCommand('opencode', 'ses_1'), 'opencode --session ses_1')
  assert.equal(resumeCommand('agy', 'x1'), 'agy --conversation x1')
})

test('nothing that is not an id or a folder reaches the shell line', () => {
  assert.equal(resumeCommand('claude', 'a; rm -rf ~'), null)
  assert.equal(resumeCommand('claude', 'a', '/x\nrm'), 'claude --resume a')
  assert.equal(resumeCommand(undefined, 'a'), null)
  assert.equal(resumeCommand('opencode', 'opencode-pid-12'), null)
})
