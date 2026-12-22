import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportText } from './handle-subagent-events'

test('a report reads as plain text on the canvas', () => {
  assert.equal(reportText('[killed] ## Sonuç\n- **3 dosya** `a.ts`\n- test geçti'), 'Sonuç 3 dosya a.ts test geçti')
  assert.equal(reportText('workflow run finished'), '')
})
