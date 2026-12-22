import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** ~/.agent-flow/config.json: what belongs to this computer, not to the repository */
export interface AgentsConfig {
  /** Folder with one sub-folder per project, each holding a markdown checklist */
  tasksDir?: string
  tasksFile: string
  /** Folders whose sub-folders are offered when starting an agent */
  projectRoots: string[]
  /** Folder to start in, by task project name, where the names differ */
  projectFolders: Record<string, string>
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
const home = (p: string) => p.replace(/^~(?=$|[/\\])/, os.homedir())

export function readConfig(file = path.join(os.homedir(), '.agent-flow', 'config.json')): AgentsConfig {
  let raw: Record<string, unknown> = {}
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {} } catch { /* no config yet */ }
  const folders = Object.entries((raw.projectFolders ?? {}) as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === 'string')
  return {
    tasksDir: typeof raw.tasksDir === 'string' ? home(raw.tasksDir) : undefined,
    tasksFile: typeof raw.tasksFile === 'string' ? path.basename(raw.tasksFile) : 'tasks.md',
    projectRoots: strings(raw.projectRoots).map(home),
    projectFolders: Object.fromEntries(folders.map(([k, v]) => [k, home(v)])),
  }
}

export function listFolders(config: AgentsConfig): string[] {
  const found = config.projectRoots.flatMap(root => {
    try {
      return fs.readdirSync(root, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => path.join(root, e.name))
    } catch { return [] }
  })
  return [...new Set([...Object.values(config.projectFolders), ...found])].sort()
}
