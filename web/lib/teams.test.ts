import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import type { Agent } from './agent-types'
import { TEAM } from './canvas-constants'
import { parseTeam, groupTeams, teamedIds, teamBubble, isHandoff, findTeamAt } from './teams'

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, name: id, parentId: 'main', state: 'thinking', spawnTime: 0, opacity: 1, x: 0, y: 0, ...over }) as Agent
const map = (...list: Agent[]) => new Map(list.map(a => [a.id, a]))

test('reads the team tag and accepts any role', () => {
  assert.deepEqual(parseTeam('[Sepet] araştırmacı'), { team: 'Sepet', role: 'araştırmacı' })
  assert.deepEqual(parseTeam('[Sepet] veri çekici'), { team: 'Sepet', role: 'veri çekici' })
  assert.equal(parseTeam('coder'), null)
  assert.equal(parseTeam('[] coder'), null)
})

test('groups by tag and parent, leaving untagged agents alone', () => {
  const teams = groupTeams(map(
    agent('[Sepet] tester', { spawnTime: 2 }), agent('[Sepet] coder', { spawnTime: 1 }),
    agent('[Arama] coder'), agent('[Arama] tester'), agent('[Sepet] diğer', { parentId: 'other' }), agent('Explore'),
  ))
  assert.deepEqual(teams.map(t => [t.name, t.parentId, t.members.map(m => m.id)]), [
    ['Sepet', 'main', ['[Sepet] coder', '[Sepet] tester']],
    ['Arama', 'main', ['[Arama] coder', '[Arama] tester']],
  ])
})

test('a lone tagged agent has no bubble until a second one joins', () => {
  const lone = map(agent('[S] coder'))
  assert.deepEqual(groupTeams(lone), [])
  assert.equal(teamedIds(lone).size, 0)
  assert.equal(findTeamAt(0, 0, lone), null)
  assert.equal(teamedIds(map(agent('[S] coder'), agent('[S] tester'))).size, 2)
})

test('bubble encloses every visible member', () => {
  const [team] = groupTeams(map(agent('[S] a', { x: -100 }), agent('[S] b', { x: 100 }), agent('[S] c', { x: 900, opacity: 0 })))
  const b = teamBubble(team)!
  assert.equal(b.x, 0)
  assert.ok(b.r > 100 && b.r < 300)
})

test('a bubble is hit inside its circle or on its title, nowhere else', () => {
  const agents = map(agent('[S] a', { x: -100 }), agent('[S] b', { x: 100 }), agent('Explore', { x: 900 }))
  const { r } = teamBubble(groupTeams(agents)[0])!
  assert.equal(findTeamAt(0, 0, agents)?.name, 'S')
  assert.equal(findTeamAt(0, -r - TEAM.titleGap - 4, agents)?.name, 'S')
  assert.equal(findTeamAt(r, -r - TEAM.titleGap - 4, agents), null)
  assert.equal(findTeamAt(0, r + 10, agents), null)
  assert.equal(findTeamAt(900, 0, agents), null)
})

test('only sequential work counts as a handoff', () => {
  const next = agent('b', { spawnTime: 12 })
  assert.equal(isHandoff(agent('a', { completeTime: 10 }), next), true)
  assert.equal(isHandoff(agent('a', { completeTime: 15 }), next), false)
  assert.equal(isHandoff(agent('a'), next), false)
})
