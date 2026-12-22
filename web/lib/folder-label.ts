/** How a working folder is written under a node */
import type { Agent } from './agent-types'

/** A sub-agent only says where it is when that differs from its parent */
export function shownFolder(agent: Agent, agents: Map<string, Agent>): string | undefined {
  const parent = agent.parentId ? agents.get(agent.parentId) : undefined
  return agent.cwd !== parent?.cwd ? agent.cwd : undefined
}

/** With the home folder as `~`; the last two parts when that does not fit */
export function folderLabel(cwd: string, fits: (text: string) => boolean): string {
  const full = cwd.replace(/^(\/Users|\/home)\/[^/]+/, '~')
  if (fits(full)) return full
  const parts = full.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `\u2026/${parts.slice(-2).join('/')}` : full
}
