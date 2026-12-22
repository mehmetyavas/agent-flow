/** Each session has its own address, /<title>-<end of its id>. The title is only there to be read. */

const LETTERS: Record<string, string> = { ı: 'i', ğ: 'g', ş: 's', ç: 'c', ö: 'o', ü: 'u' }

const slug = (text: string) => text.toLocaleLowerCase('tr').replace(/[ığşçöü]/g, c => LETTERS[c])
  .normalize('NFD').replace(/[^a-z0-9\s_./-]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '')

const keyOf = (sessionId: string) => sessionId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8)

export function agentPath(title: string, sessionId: string): string {
  return `/${slug(title) || 'ajan'}-${keyOf(sessionId)}`
}

/** The session an address names; renaming a session keeps its old addresses working */
export function sessionAt(path: string, sessionIds: string[]): string | null {
  return sessionIds.find(id => keyOf(id) && path.endsWith(`-${keyOf(id)}`)) ?? null
}
