import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Grades, ProjectInfo, Repo, RepoGrade } from '../types'
import { askProject } from '../src/kit/project'
import { findHealthScript } from '../src/kit/locate'
import { EMPTY_GRADES, followsGrade, reposOf } from '../src/model/grades'

// The Health dashboard's data: the kit's grade (`health.mjs grade --json`) for
// each repository. The rule lives in the kit (grade.mjs); the mod only asks and
// draws. A workspace grades every repository of its `## Repositories` table.

type Engine = EngineInterface

const gradesState = atom({ plugin: 'shark-overdrive', key: 'grades' } as const, EMPTY_GRADES, { shape: 'grades-1' })

let queue: Promise<void> = Promise.resolve() // one grade run at a time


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
let follow: { cancel(): void } | undefined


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

