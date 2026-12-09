import type { EngineInterface as Engine } from 'claude-code'
import { findHealthScript } from '../../kit/locate'
import { EMPTY_HEALTH, REVIEW_TIMEOUT_MS, STUCK_MARGIN_MS, healthFrom, healthFromState, reviewArgv, switchedScope } from '../../model/health'
import { readHealth, updateHealth, readGrades, updateGrades } from './state'
import { askProject } from '../../kit/project'
import { kitPaths } from '../../kit/paths'
import { asksForGrade, followsGrade, gradeFromState, rootRepos } from '../../model/grades'
import type { GradeAnswer } from '../../model/grades'
import type { Repo, RepoGrade } from '../../../types'

/** The review that runs now, or null. A review that ends compares itself with it by identity, so a review that was given up cannot clear a newer one. */
let running: { since: number } | null = null
/** What the calls that came during a run ask for, merged into one follow-up run, or null. */
let queued: { tree: string; run: boolean } | null = null

/** The commit the stop review uses as its base in this session (recorded at its start), or null. */
async function sessionBase($: Engine, reviewHook: string, root: string): Promise<string | null> {
  const input = JSON.stringify({ session_id: await $.session.id(), cwd: root })
  const ran = await $.process.run(['node', reviewHook, 'base'], { cwd: root, stdin: input, timeoutMs: 10_000 })
  const sha = ran.stdout.trim()
  return ran.exitCode === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null
}

/** Switches the block between `session` and `live`, then asks again. */
export async function switchScope($: Engine, tree: string) {
  await updateHealth($, prev => ({ ...prev, scope: switchedScope(prev) }))
  await runHealth($, tree, false)
}

/** Asks the kit for the code-health review of the working tree, or runs it when `run` is set. A call while one runs waits: all such calls make one more run when the current run ends. A run older than the review timeout plus a margin no longer blocks. */
export async function runHealth($: Engine, tree: string, run: boolean) {
  const now = await $.clock.now()
  if (running !== null && now - running.since <= REVIEW_TIMEOUT_MS + STUCK_MARGIN_MS) {
    queued = { tree, run: run || (queued?.run ?? false) }
    return
  }
  if (running !== null) $.ui.log(`shark-overdrive: a review began ${now - running.since} ms ago and never ended; a new one starts`, { to: 'debug' })
  const mine = { since: now }
  running = mine
  const before = takeQueued()
  try {
    await reviewOnce($, tree, run || (before?.run ?? false))
  } finally {
    if (running === mine) {
      running = null
      const next = takeQueued()
      if (next !== null) await runHealth($, next.tree, next.run)
    }
  }
}

/** Gives the merged waiting call, if any, and clears it. */
function takeQueued() {
  const next = queued
  queued = null
  return next
}

/** One review: reads the scope, asks the kit, and stores the answer. An error is stored as "not verified". */
async function reviewOnce($: Engine, tree: string, run: boolean) {
  const last = await readHealth($)
  try {
    const scriptPath = await findHealthScript($)
    if (scriptPath === null) {
      await updateHealth($, prev => ({ ...EMPTY_HEALTH, status: 'no-shark' as const, at: Date.now(), tree, scope: prev.scope }))
      return
    }
    const paths = await kitPaths($)
    if (paths === null) {
      await updateHealth($, prev => ({ ...EMPTY_HEALTH, status: 'unsupported-kit' as const, at: Date.now(), tree, scope: prev.scope }))
      return
    }
    if (run) await updateHealth($, prev => ({ ...prev, status: 'running' as const }))
    const root = await $.session.root()
    const scope = last.scope ?? 'session'
    const base = scope === 'session' ? await sessionBase($, paths.reviewHook, root) : null
    const ran = await $.process.run(reviewArgv(scriptPath, scope, base, run), { cwd: root, timeoutMs: REVIEW_TIMEOUT_MS })
    const made = run ? healthFrom : healthFromState
    await updateHealth($, () => ({ ...made(ran.exitCode, ran.stdout, tree, Date.now()), scope, base }))
  } catch (error) {
    await updateHealth($, prev => ({ ...EMPTY_HEALTH, status: 'not-verified' as const, notVerified: [String(error)], at: Date.now(), tree, scope: prev.scope }))
  }
}

let gradeQueue: Promise<void> = Promise.resolve()

async function gradeOne($: Engine, script: string, repo: Repo, mode: GradeAsk) {
  await updateGrades($, g => ({ ...g, running: repo.path }))
  try {
    const ask = async (argv: string[]) => {
      const ran = await $.process.run(['node', script, ...argv, '--json'], { cwd: repo.path, timeoutMs: 300_000 })
      return { exitCode: ran.exitCode, ...(JSON.parse(ran.stdout) as { grade?: RepoGrade; state?: { grade: GradeAnswer }; text?: string }) }
    }
    const last = mode === 'cached' ? gradeFromState((await ask(['state'])).state?.grade) : undefined
    const parsed = last !== undefined ? { exitCode: 0, grade: last } : await ask(mode === 'force' ? ['grade', '--force'] : ['grade'])
    const result = parsed.grade ?? { error: parsed.text ?? `exit ${parsed.exitCode}`, at: Date.now() }
    await updateGrades($, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: result } }))
  } catch (error) {
    await updateGrades($, g => ({ ...g, byPath: { ...g.byPath, [repo.path]: { error: String(error), at: Date.now() } } }))
  } finally {
    await updateGrades($, g => ({ ...g, running: null }))
  }
}

/** How the pane asks for a grade: the last one (`cached`), a grade of the current state (`fresh`), or a rescan (`force`). */
type GradeAsk = 'cached' | 'fresh' | 'force'

/** Asks the kit for the grade of each repository, one after another. With `cached` (or `false`) the kit scans only a repository that has no grade. `only` limits it to one path. */
export async function refreshGrades($: Engine, force: boolean | GradeAsk, only?: string) {
  const mode: GradeAsk = force === true ? 'force' : force === false ? 'cached' : force
  const script = await findHealthScript($)
  if (script === null) return
  const repos = (await askProject($))?.gradeRepos ?? rootRepos(await $.session.root())
  await updateGrades($, g => ({ ...g, repos, tab: g.tab === 'overview' || repos.some(r => r.path === g.tab) ? g.tab : 'overview' }))
  const targets = only === undefined ? repos : repos.filter(r => r.path === only)
  gradeQueue = gradeQueue.then(async () => {
    for (const repo of targets) await gradeOne($, script, repo, mode)
  })
  await gradeQueue
}

const FOLLOW_MS = 5000
let follow: { cancel(): void } | undefined

/** Reads the grade again while the kit grades (D-20261130-ec07, D-20261203-63f2), and asks once for a grade of the current state when none started. */
export async function refreshAndFollow($: Engine, reads = 0) {
  follow?.cancel()
  await refreshGrades($, false)
  for (const path of asksForGrade(await readGrades($), reads)) await refreshGrades($, 'fresh', path)
  if (followsGrade(await readGrades($), reads)) follow = $.clock.after(FOLLOW_MS, () => void refreshAndFollow($, reads + 1))
}

/** Selects the next tab: the overview, then each repository. */
export async function nextTab($: Engine) {
  await updateGrades($, g => {
    const tabs = ['overview', ...g.repos.map(r => r.path)]
    return { ...g, tab: tabs[(tabs.indexOf(g.tab) + 1) % tabs.length] ?? 'overview' }
  })
}

/** Selects the tab of one repository, or the overview. */
export async function openTab($: Engine, id: string) {
  await updateGrades($, g => ({ ...g, tab: id === 'overview' || g.repos.some(r => r.path === id) ? id : 'overview' }))
}

/** Selects the overview tab. */
export async function overviewTab($: Engine) {
  await updateGrades($, g => ({ ...g, tab: 'overview' }))
}
