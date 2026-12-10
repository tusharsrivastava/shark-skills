import { runHealth, refreshGrades } from './health'
import { boardIsOpen, sectionsNow } from './options'
import { questionsFromStore } from '../../kit/decisions'
import { gitFacts } from '../../kit/git'
import { handoffFacts } from '../../kit/handoff'
import { findHealthScript } from '../../kit/locate'
import { kitPaths } from '../../kit/paths'
import { readPresence } from '../../kit/presence'
import { slackLink } from '../../kit/slack'
import { facts } from '../session-facts'
import { KEEP_BUCKETS, bucketOf } from '../../model/activity'
import type { Activity } from '../../../types'
import type { EngineInterface as Engine } from 'claude-code'
import { readGrades, updateActivity, updateBoard } from './state'

/** Counts one tool call in its 10 s bucket and drops the buckets older than an hour. */
export async function countCall($: Engine) {
  const now = bucketOf(Date.now())
  await updateActivity($, prev => {
    const next: Activity = {}
    for (const [k, v] of Object.entries(prev)) if (Number(k) > now - KEEP_BUCKETS) next[k] = v
    next[String(now)] = (next[String(now)] ?? 0) + 1
    return next
  })
}

/** Tells whether the kit refused the `paths` command. A kit that does not answer is not known to be too old. */
async function isKitTooOld($: Engine): Promise<boolean> {
  try {
    if ((await findHealthScript($)) === null) return false
    return (await kitPaths($)) === null
  } catch {
    return false
  }
}

/** Reads the questions, the handoff file, git and the kit version again, and writes them to the board state. */
export async function refreshBoard($: Engine) {
  const [questions, handoff, git, kitUnsupported, presence] = await Promise.all([questionsFromStore($), handoffFacts($), gitFacts($), isKitTooOld($), readPresence($, slackLink.state === 'up')])
  facts.presence = presence
  if (git !== null && sectionsNow().includes('health')) void runHealth($, git.tree, false)
  await updateBoard($, prev => ({
    questions,
    next: handoff?.next ?? [],
    queue: handoff?.queue ?? 0,
    queued: handoff?.queued ?? [],
    backlog: handoff?.backlog ?? [],
    handoffPath: handoff?.path ?? null,
    ship: handoff?.ship ?? null,
    branch: git?.branch ?? prev.branch,
    changed: git?.changed ?? prev.changed,
    kitUnsupported,
  }))
}

/** Runs the code-health review and the grade now. */
export async function rescanHealth($: Engine) {
  const git = await gitFacts($)
  void runHealth($, git?.tree ?? '', true)
  const grades = await readGrades($)
  await refreshGrades($, true, grades.tab === 'overview' ? undefined : grades.tab)
}

let testsSeen = ''
/** Reads the grades again when the kit's test answer changed (its `state` command; the pane reads no kit file). */
export async function refreshIfTested($: Engine) {
  try {
    if (!(await boardIsOpen($))) return
    const script = await findHealthScript($)
    if (script === null) return
    const ran = await $.process.run(['node', script, 'state', '--json', '--scope', 'live'], { cwd: await $.session.root(), timeoutMs: 30_000 })
    const tests = (JSON.parse(ran.stdout) as { state?: { tests?: { run?: { at?: number } | null; state?: string } } }).state?.tests
    const seen = JSON.stringify([tests?.run?.at ?? null, tests?.state ?? null])
    if (seen === testsSeen) return
    testsSeen = seen
    await refreshGrades($, false)
  } catch {
    return
  }
}
