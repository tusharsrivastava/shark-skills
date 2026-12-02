import { runHealth, refreshGrades } from './health'
import { boardIsOpen, sectionsNow } from './options'
import { questionsFromStore } from '../../kit/decisions'
import { gitFacts } from '../../kit/git'
import { handoffFacts } from '../../kit/handoff'
import { KEEP_BUCKETS, bucketOf } from '../../model/activity'
import type { Activity } from '../../../types'
import type { EngineInterface } from 'claude-code'
import { readGrades, updateActivity, updateBoard } from './state'

type Engine = EngineInterface
// ---- Sonar: tool calls per 10 s, drawn as a braille chart --------------------


// Counts one tool call in its 10 s bucket and drops buckets older than an hour.
export async function countCall($: Engine) {
  const now = bucketOf(Date.now())
  await updateActivity($, prev => {
    const next: Activity = {}
    for (const [k, v] of Object.entries(prev)) if (Number(k) > now - KEEP_BUCKETS) next[k] = v
    next[String(now)] = (next[String(now)] ?? 0) + 1
    return next
  })
}

// Reads every source again. Called when the pane opens, after each main turn,
// and on the `r` key. The pane draws from the state this writes.
export async function refreshBoard($: Engine) {
  const [questions, handoff, git] = await Promise.all([questionsFromStore($), handoffFacts($), gitFacts($)])
  // What code-health did not review: the kit computes it (no analyzer runs); not awaited, so the panel does not wait.
  if (git !== null && sectionsNow().includes('health')) void runHealth($, git.tree, false)
  await updateBoard($, prev => ({
    questions,
    next: handoff?.next ?? [],
    queue: handoff?.queue ?? 0,
    queued: handoff?.queued ?? [],
    backlog: handoff?.backlog ?? [],
    handoffPath: handoff?.path ?? null,
    branch: git?.branch ?? prev.branch,
    changed: git?.changed ?? prev.changed,
  }))
}

// The `h` key: run the review and the grade now.
export async function rescanHealth($: Engine) {
  const git = await gitFacts($)
  void runHealth($, git?.tree ?? '', true)
  const grades = await readGrades($)
  await refreshGrades($, true, grades.tab === 'overview' ? undefined : grades.tab)
}

// ---- Gate ------------------------------------------------------------------------

// The kit records each test run (hooks/test-results.mjs) and the grade carries its state; the pane only draws it.
// After a Bash call it looks if the record changed, so a gate run shows at once.
let testsFile: string | null | undefined
let testsSeen = ''
export async function refreshIfTested($: Engine) {
  try {
    if (!(await boardIsOpen($))) return
    if (testsFile === undefined) {
      const root = await $.session.root()
      const ran = await $.process.run(['git', 'rev-parse', '--git-path', 'shark-health/tests.json'], { cwd: root })
      const file = ran.stdout.trim()
      testsFile = ran.exitCode === 0 ? (file.startsWith('/') ? file : `${root}/${file}`) : null
    }
    if (testsFile === null || !(await $.fs.exists(testsFile))) return
    const text = await $.fs.read(testsFile)
    if (text === testsSeen) return
    testsSeen = text
    await refreshGrades($, false)
  } catch {
    // The next turn end refreshes it.
  }
}
