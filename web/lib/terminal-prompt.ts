/** The question an agent's terminal is waiting on, read off its last screen */
export interface TerminalPrompt {
  question: string
  options: { key: string; label: string }[]
}

const OPTION = /^\s*(?:[❯›>]\s*)?([1-9])[.)]\s+(\S.*)$/
const POINTED = /^\s*[❯›>]\s*[1-9][.)]\s+\S/
const QUESTION_LINES = 12

/** Frames drawn around the text, and rules between its parts */
const bare = (line: string) => line.replace(/^\s*[│┃|]/, '').replace(/[│┃|]\s*$/, '').trimEnd()
const isRule = (line: string) => /^[\s─━═╌┄╭╮╰╯┌┐└┘▔▁-]*$/.test(line)

export function readPrompt(screen: readonly string[]): TerminalPrompt | null {
  const lines = screen.map(bare)
  // The pointer marks a live list; numbered lines without one are just text
  const pointed = lines.findLastIndex(l => POINTED.test(l))
  if (pointed < 0) return null
  let first = -1
  for (let i = pointed; i >= 0; i--) if (OPTION.exec(lines[i])?.[1] === '1') { first = i; break }
  if (first < 0) return null

  const options: TerminalPrompt['options'] = []
  for (const line of lines.slice(first)) {
    const found = OPTION.exec(line)
    if (found && Number(found[1]) === options.length + 1) options.push({ key: found[1], label: found[2].trim() })
  }
  const above: string[] = []
  for (let i = first - 1; i >= 0 && above.length < QUESTION_LINES; i--) {
    if (isRule(lines[i])) { if (lines[i].trim() && above.length) break; continue }
    above.unshift(lines[i].trim())
  }
  return { question: above.join('\n'), options }
}
