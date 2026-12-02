/** Rules of the Health block's code review: its range, its command and its state from the review's output. */
import type { Health, HealthFinding } from '../../types'

export const EMPTY_HEALTH: Health = { status: 'unknown', findings: [], notVerified: [], files: 0, at: null, tree: '' }

/** The text that says the kit is too old for the pane, in the header and in the Health block (D-20261202-b376, D-20261202-5528). */
export const UNSUPPORTED_KIT = 'unsupported kit version'

/** Tells whether the kit refused a command that this pane needs. */
export const isKitUnsupported = (h: Health) => h.status === 'unsupported-kit'

export const REVIEW_TIMEOUT_MS = 300_000

/** The time after the review timeout from which a review that has not ended no longer blocks a new one. */
export const STUCK_MARGIN_MS = 30_000

/** The range of the review: `session` covers all changes since the session started, `live` only the uncommitted ones. */
export type Scope = 'session' | 'live'
export const nextScope = (s: Scope): Scope => (s === 'session' ? 'live' : 'session')
/** Gives the footer's look of a range: its icon (an Icons key) and its name. */
export const scopeLook = (s: Scope) =>
  s === 'session' ? ({ icon: 'since', name: 'session' } as const) : ({ icon: 'live', name: 'live' } as const)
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

/** Makes the block's state from the output of `health.mjs review --json`. */
export const healthFrom = (exitCode: number, stdout: string, tree: string, at: number): Health => {
  let parsed: { status?: Health['status']; findings?: HealthFinding[]; notVerified?: string[]; files?: string[]; review?: { stale: string[] } } = {}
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
  if (parsed.status === undefined) return { ...EMPTY_HEALTH, status: 'not-verified', notVerified: [`no status from the review (exit ${exitCode})`], at, tree }
  if (parsed.status === 'not-set-up') return { ...EMPTY_HEALTH, status: 'not-set-up', notVerified, at, tree }
  return { status: parsed.status, ...base }
}
