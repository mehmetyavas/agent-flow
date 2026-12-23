/** Sessions that are open but have had no work for a while, and the switch that shows them */
import type { SessionInfo } from './bridge-types'

const KEY = 'agent-flow:show-waiting'

export function loadShowWaiting(): boolean {
  try { return window.localStorage.getItem(KEY) !== 'off' } catch { return true }
}

export function saveShowWaiting(show: boolean): void {
  try { window.localStorage.setItem(KEY, show ? 'on' : 'off') } catch { /* this visit only */ }
}

export function hiddenAsWaiting(session: SessionInfo, show: boolean): boolean {
  return !show && session.waiting === true
}
