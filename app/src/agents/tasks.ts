import * as fs from 'fs'
import * as path from 'path'
import type { AgentsConfig } from './config'

export interface Task {
  id: string
  project: string
  section: string
  text: string
  state: 'todo' | 'doing' | 'blocked'
  /** Issue key when the checklist is synced with Plane */
  plane?: string
  file: string
  line: number
}

const STATES = { ' ': 'todo', '~': 'doing', '!': 'blocked' } as const

/** Open items of one checklist; indented items belong to the one above and are left out */
export function parseTasks(markdown: string, project: string, file: string): Task[] {
  const tasks: Task[] = []
  let section = ''
  let fenced = false
  markdown.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) fenced = !fenced
    if (fenced) return
    const heading = /^#{2,}\s+(.*)/.exec(line)
    if (heading) { section = plain(heading[1]); return }
    const item = /^[-*] \[([ ~!])\]\s+(.*)/.exec(line)
    if (!item) return
    const plane = /<!--\s*plane:([A-Za-z0-9]+-\d+)\s*-->/.exec(item[2])?.[1]
    const text = plain(item[2])
    if (!text) return
    tasks.push({
      id: plane ?? `${project}:${text.slice(0, 80)}`, project, section, text,
      state: STATES[item[1] as keyof typeof STATES], plane, file, line: i + 1,
    })
  })
  return tasks
}

/** Markdown as it reads: comments, links and emphasis marks removed */
function plain(text: string): string {
  return text
    .replace(/<!--.*?-->/g, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ').trim()
}

export function readTasks(config: AgentsConfig): Task[] {
  const { tasksDir, tasksFile } = config
  if (!tasksDir) return []
  let projects: string[] = []
  try {
    projects = fs.readdirSync(tasksDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)
  } catch { return [] }
  return projects.flatMap(project => {
    const file = path.join(tasksDir, project, tasksFile)
    try { return parseTasks(fs.readFileSync(file, 'utf8'), project, file) } catch { return [] }
  })
}
