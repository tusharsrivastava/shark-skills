import type { Health, HealthFinding } from '../../types'
export const EMPTY_HEALTH: Health = { status: 'unknown', findings: [], notVerified: [], files: 0, at: null, tree: '' }

export const EXIT_MISSING_ROWS = 3

export const REVIEW_TIMEOUT_MS = 300_000

// ---- Scope: what range the block reviews ------------------------------------
// `session` (the default) reviews what changed since the session started,
// committed or not: the range of the stop review (hooks/health-review.mjs).
// `live` reviews only the changes that are not committed.

export type Scope = 'session' | 'live'
export const nextScope = (s: Scope): Scope => (s === 'session' ? 'live' : 'session')
/** The footer's look of a range: its icon (an Icons key) and its name. */
export const scopeLook = (s: Scope) =>
  s === 'session' ? ({ icon: 'since', name: 'session' } as const) : ({ icon: 'live', name: 'live' } as const)
export const reviewHookOf = (healthScript: string) => healthScript.replace(/skills\/code-health\/scripts\/health\.mjs$/, 'hooks/health-review.mjs')

/**
 * The review command: with the session's base for `session`, else (live, or no recorded base) the working tree.
 * Without `run` it only asks what is stale; no analyzer runs.
 */
export const reviewArgv = (script: string, scope: Scope, base: string | null, run: boolean) => [
  'node', script, 'review', '--json',
  ...(run ? [] : ['--status']),
  ...(scope === 'session' && base !== null ? ['--base', base] : []),
]

/** The range the last review covered: the session only when it had the session's base. */
export const reviewedScope = (h: Health): Scope => ((h.scope ?? 'session') === 'session' && typeof h.base === 'string' ? 'session' : 'live')

/** The scope `v` picks: the one the block does not show now. */
export const switchedScope = (h: Health): Scope => nextScope(reviewedScope(h))

const statusOf = (h: { findings: HealthFinding[]; notVerified: string[]; stale: number }): Health['status'] => {
  if (h.findings.length > 0) return 'findings'
  if (h.notVerified.length > 0) return 'not-verified'
  return h.stale > 0 ? 'stale' : 'clean'
}

// What `health.mjs review --json` printed, as the block's state.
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
