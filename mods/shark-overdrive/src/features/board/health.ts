import type { EngineInterface } from 'claude-code'
import { findHealthScript } from '../../kit/locate'
import { EMPTY_HEALTH, REVIEW_TIMEOUT_MS, healthFrom, reviewArgv, reviewHookOf, switchedScope } from '../../model/health'
import { readHealth, updateHealth, readGrades, updateGrades } from './state'
import { askProject } from '../../kit/project'
import { followsGrade, reposOf } from '../../model/grades'
import type { Repo, RepoGrade } from '../../../types'


// The Health block's data: shark:code-health's own review (`health.mjs diff
// --json`), run against the working tree. One rule, one place: the mod never
// runs an analyzer itself; it asks the kit's script and draws the answer.

type Engine = EngineInterface


let running = false


/** The commit the stop review uses as its base in this session (recorded at its start), or null. */
async function sessionBase($: Engine, script: string, root: string): Promise<string | null> {
  const input = JSON.stringify({ session_id: await $.session.id(), cwd: root })
  const ran = await $.process.run(['node', reviewHookOf(script), 'base'], { cwd: root, stdin: input, timeoutMs: 10_000 })
  const sha = ran.stdout.trim()
  return ran.exitCode === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null
}


/** Switches the block between `session` and `live`, then asks again. */
export async function switchScope($: Engine, tree: string) {
  await updateHealth($, prev => ({ ...prev, scope: switchedScope(prev) }))
  await runHealth($, tree, false)
}


// Asks the kit what is stale, or with `run` (the rescan key) runs the review; a second call while one runs does
// nothing. `tree` is the porcelain text at the call.
export async function runHealth($: Engine, tree: string, run: boolean) {
  if (running) return
  const last = await readHealth($)
  running = true
  try {
    const scriptPath = await findHealthScript($)
    if (scriptPath === null) {
      await updateHealth($, prev => ({ ...EMPTY_HEALTH, status: 'no-shark' as const, at: Date.now(), tree, scope: prev.scope }))
      return
    }
    if (run) await updateHealth($, prev => ({ ...prev, status: 'running' as const }))
    const root = await $.session.root()
    const scope = last.scope ?? 'session'
    const base = scope === 'session' ? await sessionBase($, scriptPath, root) : null
    // The first review of a session analyzes every changed file (minutes on a long session); the kit caches each
    // file's result by content, so later reviews take seconds. Not awaited by the panel.
    const ran = await $.process.run(reviewArgv(scriptPath, scope, base, run), { cwd: root, timeoutMs: REVIEW_TIMEOUT_MS })
    await updateHealth($, () => ({ ...healthFrom(ran.exitCode, ran.stdout, tree, Date.now()), scope, base }))
  } catch (error) {
    await updateHealth($, prev => ({ ...EMPTY_HEALTH, status: 'not-verified' as const, notVerified: [String(error)], at: Date.now(), tree, scope: prev.scope }))
  } finally {
    running = false
  }
}

// The Health dashboard's data: the kit's grade (`health.mjs grade --json`) for
// each repository. The rule lives in the kit (grade.mjs); the mod only asks and
// draws. A workspace grades every repository of its `## Repositories` table.

let queue: Promise<void> = Promise.resolve() // one grade run at a time

async function gradeOne($: Engine, script: string, repo: Repo, force: boolean) {
  await updateGrades($, g => ({ ...g, running: repo.path }))
  try {
    const ask = async (flag: string[]) => {
      const ran = await $.process.run(['node', script, 'grade', '--json', ...flag], { cwd: repo.path, timeoutMs: 300_000 })
      return { exitCode: ran.exitCode, ...(JSON.parse(ran.stdout) as { grade?: RepoGrade; text?: string }) }
    }
    const last = force ? null : await ask(['--cached'])
    const parsed = last?.grade !== undefined ? last : await ask(force ? ['--force'] : [])
    const result = parsed.grade ?? { error: parsed.text ?? `exit ${parsed.exitCode}`, at: Date.now() }
    await updateGrades($, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: result } }))
  } catch (error) {
    await updateGrades($, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: { error: String(error), at: Date.now() } } }))
  } finally {
    await updateGrades($, g => ({ ...g, running: null }))
  }
}

// Grades every repository, one after another, in the background. Without
// `force` the kit gives its last grade, marked stale when something changed
// (no scan), and scans only a repository that has no grade. `only` limits it to one path.
export async function refreshGrades($: Engine, force: boolean, only?: string) {
  const script = await findHealthScript($)
  if (script === null) return
  const repos = reposOf(await askProject($), await $.session.root())
  await updateGrades($, g => ({ ...g, repos, tab: g.tab === 'overview' || repos.some(r => r.path === g.tab) ? g.tab : 'overview' }))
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
  if (followsGrade(await readGrades($), reads)) follow = $.clock.after(FOLLOW_MS, () => void refreshAndFollow($, reads + 1))
}

// The `t` key: the next tab (overview, then each repository); `o`: overview.
export async function nextTab($: Engine) {
  await updateGrades($, g => {
    const tabs = ['overview', ...g.repos.map(r => r.path)]
    return { ...g, tab: tabs[(tabs.indexOf(g.tab) + 1) % tabs.length] ?? 'overview' }
  })
}

export async function overviewTab($: Engine) {
  await updateGrades($, g => ({ ...g, tab: 'overview' }))
}
