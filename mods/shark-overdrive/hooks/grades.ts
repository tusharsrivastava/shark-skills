import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Grades, ProjectInfo, Repo, RepoGrade } from '../types'
import { askProject, findHealthScript } from './health'

// The Health dashboard's data: the kit's grade (`health.mjs grade --json`) for
// each repository. The rule lives in the kit (grade.mjs); the mod only asks and
// draws. A workspace grades every repository of its `## Repositories` table.

type Engine = EngineInterface

export const EMPTY_GRADES: Grades = { repos: [], byPath: {}, running: null, tab: 'overview' }
const gradesState = atom({ plugin: 'shark-overdrive', key: 'grades' } as const, EMPTY_GRADES, { shape: 'grades-1' })

let queue: Promise<void> = Promise.resolve() // one grade run at a time

// The repositories to grade: the workspace's (the kit reads the project file), else the session's own root.
export const reposOf = (info: ProjectInfo | null, root: string): Repo[] =>
  info !== null && info.repositories.length > 0 ? info.repositories : [{ name: root.split('/').pop() ?? 'repository', path: root }]

async function gradeOne($: Engine, script: string, repo: Repo, force: boolean) {
  await update($, gradesState, g => ({ ...g, running: repo.path }))
  try {
    const ask = async (flag: string[]) => {
      const ran = await $.process.run(['node', script, 'grade', '--json', ...flag], { cwd: repo.path, timeoutMs: 300_000 })
      return { exitCode: ran.exitCode, ...(JSON.parse(ran.stdout) as { grade?: RepoGrade; text?: string }) }
    }
    const last = force ? null : await ask(['--cached'])
    const parsed = last?.grade !== undefined ? last : await ask(force ? ['--force'] : [])
    const result = parsed.grade ?? { error: parsed.text ?? `exit ${parsed.exitCode}`, at: Date.now() }
    await update($, gradesState, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: result } }))
  } catch (error) {
    await update($, gradesState, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: { error: String(error), at: Date.now() } } }))
  } finally {
    await update($, gradesState, g => ({ ...g, running: null }))
  }
}

// Grades every repository, one after another, in the background. Without
// `force` the kit gives its last grade, marked stale when something changed
// (no scan), and scans only a repository that has no grade. `only` limits it to one path.
export async function refreshGrades($: Engine, force: boolean, only?: string) {
  const script = await findHealthScript($)
  if (script === null) return
  const repos = reposOf(await askProject($), await $.session.root())
  await update($, gradesState, g => ({ ...g, repos, tab: g.tab === 'overview' || repos.some(r => r.path === g.tab) ? g.tab : 'overview' }))
  const targets = only === undefined ? repos : repos.filter(r => r.path === only)
  queue = queue.then(async () => {
    for (const repo of targets) await gradeOne($, script, repo, force)
  })
  await queue
}

const FOLLOW_MS = 5000
const FOLLOW_START = 2 // reads in which the kit's hook can still start its run
const FOLLOW_MAX = 60 // 5 minutes
let follow: { cancel(): void } | undefined

/** Whether the pane reads the last grade again: one is stale, and the kit grades it (or can still start to). */
export const followsGrade = (grades: Grades, reads: number): boolean =>
  reads < FOLLOW_MAX &&
  grades.repos.some(r => {
    const g = grades.byPath[r.path]
    return g !== undefined && 'stale' in g && g.stale === true && (g.running === true || reads < FOLLOW_START)
  })

// After a turn the kit's Stop hook can grade in the background (D-20261130-ec07): read the last grade until it is new.
export async function refreshAndFollow($: Engine, reads = 0) {
  follow?.cancel()
  await refreshGrades($, false)
  if (followsGrade(await read($, gradesState), reads)) follow = $.clock.after(FOLLOW_MS, () => void refreshAndFollow($, reads + 1))
}

// The `t` key: the next tab (overview, then each repository); `o`: overview.
export async function nextTab($: Engine) {
  await update($, gradesState, g => {
    const tabs = ['overview', ...g.repos.map(r => r.path)]
    return { ...g, tab: tabs[(tabs.indexOf(g.tab) + 1) % tabs.length] ?? 'overview' }
  })
}

export async function overviewTab($: Engine) {
  await update($, gradesState, g => ({ ...g, tab: 'overview' }))
}

// Grade colours by band: A teal, B green, C amber, D and F coral.
export const gradeTone = (grade: string | null | undefined) => {
  const letter = (grade ?? '')[0]
  return letter === 'A' ? 'accent' : letter === 'B' ? 'green' : letter === 'C' ? 'amber' : letter === undefined || letter === '' ? 'muted' : 'coral'
}

// A thin line bar for a 0-100 score: a heavy line for the fill, a dotted track
// for the rest. No score: the whole track.
export const scoreBar = (score: number | null, cells: number) => {
  if (score === null) return { fill: '', track: '·'.repeat(cells) }
  const filled = Math.round((Math.max(0, Math.min(100, score)) / 100) * cells)
  return { fill: '━'.repeat(filled), track: '·'.repeat(cells - filled) }
}
