/** Rules of the Health block's code review: its range, its command and its state from the review's output. */
import type { Health, HealthFinding } from '../../types'

export const EMPTY_HEALTH: Health = { status: 'unknown', findings: [], notVerified: [], files: 0, at: null, tree: '' }

const EXIT_MISSING_ROWS = 3

export const REVIEW_TIMEOUT_MS = 300_000

/** The range of the review: `session` covers all changes since the session started, `live` only the uncommitted ones. */
export type Scope = 'session' | 'live'
export const nextScope = (s: Scope): Scope => (s === 'session' ? 'live' : 'session')
/** Gives the footer's look of a range: its icon (an Icons key) and its name. */
export const scopeLook = (s: Scope) =>
  s === 'session' ? ({ icon: 'since', name: 'session' } as const) : ({ icon: 'live', name: 'live' } as const)
/** Gives the path of the stop-review hook that sits next to the health script. */
export const reviewHookOf = (healthScript: string) => healthScript.replace(/skills\/code-health\/scripts\/health\.mjs$/, 'hooks/health-review.mjs')

/**
 * Gives the review command: it uses the session's base for `session`, else the working tree.
 * Without `run` it only asks what is stale, and no analyzer runs.
 */
export const reviewArgv = (script: string, scope: Scope, base: string | null, run: boolean) => [
  'node', script, 'review', '--json',
  ...(run ? [] : ['--status']),
  ...(scope === 'session' && base !== null ? ['--base', base] : []),
]

/** Gives the range the last review covered: the session only when it had the session's base. */
export const reviewedScope = (h: Health): Scope => ((h.scope ?? 'session') === 'session' && typeof h.base === 'string' ? 'session' : 'live')

/** Gives the scope that the `v` key picks: the one the block does not show now. */
export const switchedScope = (h: Health): Scope => nextScope(reviewedScope(h))

const statusOf = (h: { findings: HealthFinding[]; notVerified: string[]; stale: number }): Health['status'] => {
  if (h.findings.length > 0) return 'findings'
  if (h.notVerified.length > 0) return 'not-verified'
  return h.stale > 0 ? 'stale' : 'clean'
}

/** Makes the block's state from the output of `health.mjs review --json`. */
export const healthFrom = (exitCode: number, stdout: string, tree: string, at: number): Health => {
  let parsed: { code?: number; findings?: HealthFinding[]; notVerified?: string[]; files?: string[]; review?: { stale: string[] } } = {}
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return { ...EMPTY_HEALTH, status: 'not-verified', notVerified: [`no JSON from the review (exit ${exitCode})`], at, tree }
  }
  const findings = (parsed.findings ?? []).map(f => ({ ruleId: f.ruleId, level: f.level, file: f.file, line: f.line, message: f.message }))
  const notVerified = parsed.notVerified ?? []
  const files = parsed.files?.length ?? 0
  const stale = parsed.review?.stale.length ?? 0
  const base = { findings, notVerified, files, stale, at, tree }
  const code = parsed.code ?? exitCode
  if (code === EXIT_MISSING_ROWS) return { ...EMPTY_HEALTH, status: 'not-set-up', notVerified, at, tree }
  return { status: statusOf(base), ...base }
}
