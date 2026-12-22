import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from './agent-types'
import { folderLabel, shownFolder } from './folder-label'
import { handleAgentSpawn, handleAgentCwd } from '@/hooks/simulation/handle-agent-events'

test('writes the folder from home, or its last two parts when too long', () => {
  assert.equal(folderLabel('/Users/x/Projects/GitHub/agent-flow', () => true), '~/Projects/GitHub/agent-flow')
  assert.equal(folderLabel('/Users/x/Projects/GitHub/agent-flow', () => false), '…/GitHub/agent-flow')
  assert.equal(folderLabel('/tmp', () => false), '/tmp')
})

test('agents carry folder and program, and a sub-agent shows only a different folder', () => {
  const state = { agents: new Map<string, Agent>(), edges: [], timelineEntries: new Map(), conversations: new Map(), toolCalls: new Map(), particles: [], discoveries: [], fileAttention: new Map() } as never as Parameters<typeof handleAgentSpawn>[2]
  const ctx = { getContextWindowSize: () => 1, blockIdCounter: { current: 0 }, syncForceSimulation: () => {} } as never
  handleAgentSpawn({ name: 'main', isMain: true, cwd: '/w', client: 'agy' }, 0, state, ctx)
  handleAgentSpawn({ name: 'same', parent: 'main', cwd: '/w' }, 0, state, ctx)
  handleAgentSpawn({ name: 'codex', isMain: true, runtime: 'codex' }, 0, state, ctx)
  const get = (id: string) => state.agents.get(id)!
  assert.deepEqual([get('main').client, get('same').client, get('codex').client], ['agy', 'agy', 'codex'])
  assert.equal(shownFolder(get('main'), state.agents), '/w')
  assert.equal(shownFolder(get('same'), state.agents), undefined)
  handleAgentCwd({ agent: 'same', cwd: '/w/tree' }, state)
  assert.equal(shownFolder(get('same'), state.agents), '/w/tree')
})
