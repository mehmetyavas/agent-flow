/** The desktop app catches these addresses before anything is loaded; a plain browser just opens the page */
export const inApp = () => typeof window !== 'undefined' && '__AJAN_EKRANI__' in window
export const tell = (what: string, params: Record<string, string>) =>
  window.location.assign(`/__app/${what}?${new URLSearchParams(params)}`)

/** Whether the app can bring up the window an agent runs in */
export const canGoTo = () => inApp() && navigator.userAgent.includes('Windows')
/** `path`: the agent's page here, for one that runs in this app */
export const goTo = (session: string, path: string) => tell('place', { session, path })
