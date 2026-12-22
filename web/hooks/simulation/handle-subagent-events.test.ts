import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { parseOutcome } from './handle-subagent-events'

test('reads how a run ended from its summary', () => {
  assert.equal(parseOutcome('Found three callers'), 'done')
  assert.equal(parseOutcome('[killed] Agent "x" was stopped'), 'stopped')
  assert.equal(parseOutcome('[failed] Agent "x" failed'), 'failed')
  assert.equal(parseOutcome('[Sepet] özet'), 'done')
})
