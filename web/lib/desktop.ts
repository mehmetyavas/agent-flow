/** The desktop app catches these addresses before anything is loaded; a plain browser just opens the page */
export const inApp = () => typeof window !== 'undefined' && '__AJAN_EKRANI__' in window
const untold: string[] = []
let telling: ReturnType<typeof setTimeout> | undefined
/** One at a time: an address set right after another would replace it before the app sees it */
export function tell(what: string, params: Record<string, string>) {
  untold.push(`/__app/${what}?${new URLSearchParams(params)}`)
  const next = () => {
    const address = untold.shift()
    telling = address ? setTimeout(next, 40) : undefined
    if (address) window.location.assign(address)
  }
  if (!telling) next()
}

/** Whether the app can bring up the window an agent runs in */
export const canGoTo = () => inApp() && navigator.userAgent.includes('Windows')
/** `path`: the agent's page here, for one that runs in this app */
export const goTo = (session: string, path: string) => tell('place', { session, path })
