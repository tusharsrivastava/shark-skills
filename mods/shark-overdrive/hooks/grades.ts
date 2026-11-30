import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Grades, Repo, RepoGrade } from '../types'
import { findHealthScript } from './health'

// The Health dashboard's data: the kit's grade (`health.mjs grade --json`) for
// each repository. The rule lives in the kit (grade.mjs); the mod only asks and
// draws. A workspace grades every repository of its `## Repositories` table.

type Engine = EngineInterface

export const EMPTY_GRADES: Grades = { repos: [], byPath: {}, running: null, tab: 'overview' }
const gradesState = atom({ plugin: 'shark-overdrive', key: 'grades' } as const, EMPTY_GRADES, { shape: 'grades-1' })

let queue: Promise<void> = Promise.resolve() // one grade run at a time

// One `| name | `path` | remote | role |` row, or null for the header, the
// divider or a template placeholder.
const repoRow = (row: string, root: string): Repo | null => {
  const cells = row.split('|').map(c => c.trim())
  const name = cells[1] ?? ''
  const path = (cells[2] ?? '').replace(/^`|`$/g, '').trim()
  const isRow = name !== '' && name !== 'Name' && !/^-+$/.test(name) && path !== '' && !path.startsWith('<')
  if (!isRow) return null
  return { name, path: path.startsWith('/') ? path : `${root}/${path.replace(/^\.\//, '')}` }
}

// The rows of `## Repositories`, paths made absolute.
export const reposFrom = (text: string, root: string): Repo[] => {
  const body = /^##\s+Repositories\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(text)?.[1] ?? ''
  return body.split('\n').map(row => repoRow(row, root)).filter((r): r is Repo => r !== null)
}

// The repositories to grade: the workspace's, else the session's own root.
async function reposOf($: Engine): Promise<Repo[]> {
  const root = await $.session.root()
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    try {
      if (!(await $.fs.exists(file))) continue
      const repos = reposFrom(await $.fs.read(file), root)
      if (repos.length > 0) return repos
    } catch {
      // Try the next file.
    }
  }
  return [{ name: root.split('/').pop() ?? 'repository', path: root }]
}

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
  const repos = await reposOf($)
  await update($, gradesState, g => ({ ...g, repos, tab: g.tab === 'overview' || repos.some(r => r.path === g.tab) ? g.tab : 'overview' }))
  const targets = only === undefined ? repos : repos.filter(r => r.path === only)
  queue = queue.then(async () => {
    for (const repo of targets) await gradeOne($, script, repo, force)
  })
  await queue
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
