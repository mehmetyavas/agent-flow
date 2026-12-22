import type { AgentOutcome } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import type { MutableEventState } from './process-event'
import { edgeId, asString, LABEL_LEN_SHORT } from './types'

/** Background runs that did not complete are reported as "[status] summary" */
export function parseOutcome(summary: string): AgentOutcome {
  const status = /^\[(\w+)\]/.exec(summary)?.[1]
  if (status === 'killed' || status === 'stopped') return 'stopped'
  if (status === 'failed' || status === 'error') return 'failed'
  return 'done'
}

/** The report as plain running text, or '' when it says nothing */
export function reportText(summary: string): string {
  const text = summary.replace(/^\[\w+\]\s*/, '').replace(/```\w*|\*\*|`|^#+ |^[-*] /gm, '').replace(/\s+/g, ' ').trim()
  return text === 'workflow run finished' ? '' : text
}

export function handleSubagentDispatch(
  payload: Record<string, unknown>,
  currentTime: number,
  state: MutableEventState,
): void {
  const parentName = asString(payload.parent)
  const childName = asString(payload.child)
  const eid = edgeId(parentName, childName)
  const task = asString(payload.task)

  state.particles.push({
    id: `p-disp-${currentTime}-${eid}`,
    edgeId: eid, progress: 0,
    type: 'dispatch', color: COLORS.dispatch,
    size: 6, trailLength: 0.2,
    label: task.slice(0, LABEL_LEN_SHORT),
  })
}

export function handleSubagentReturn(
  payload: Record<string, unknown>,
  currentTime: number,
  state: MutableEventState,
): void {
  const parentName = asString(payload.parent)
  const childName = asString(payload.child)
  const eid = edgeId(parentName, childName)
  const summary = asString(payload.summary)
  const child = state.agents.get(childName)
  if (child) state.agents.set(childName, { ...child, outcome: parseOutcome(summary), report: reportText(summary) })

  state.particles.push({
    id: `p-ret-${currentTime}-${eid}`,
    edgeId: eid, progress: 1,
    type: 'return', color: COLORS.return,
    size: 5, trailLength: 0.2,
    label: summary.slice(0, LABEL_LEN_SHORT),
  })
}
