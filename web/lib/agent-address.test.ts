import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentPath, sessionAt } from './agent-address'

const id = '11111111-2222-4333-8444-55551234abcd'

test('an address reads as the title and finds its session', () => {
  assert.equal(agentPath('Kur bakalım nasılmış?', id), '/kur-bakalim-nasilmis-1234abcd')
  assert.equal(sessionAt('/kur-bakalim-nasilmis-1234abcd', ['other', id]), id)
})

test('it survives a rename, odd titles and other id shapes', () => {
  assert.equal(sessionAt('/eski-ad-1234abcd', [id]), id)
  assert.equal(agentPath('🚀', id), '/ajan-1234abcd')
  assert.equal(sessionAt(agentPath('İş', 'ses_4aBcDeFgH'), ['ses_4aBcDeFgH']), 'ses_4aBcDeFgH')
  assert.equal(sessionAt('/', [id]), null)
  assert.equal(sessionAt('/yok-12345678', [id]), null)
})
