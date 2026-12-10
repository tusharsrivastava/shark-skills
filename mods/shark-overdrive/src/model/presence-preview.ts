/** Sample inputs of the presence row, so the owner can see each case on the real board. They change no real state. */
import type { AwayCounts } from '../../types'
import type { PresenceInput, PresenceState, ThreadCounts } from './presence'

export const PREVIEW_CASES = 9

type Sample = { state: PresenceState; awayFor?: number; counts?: Partial<AwayCounts> | null; threads?: ThreadCounts }

const MINUTE = 60_000
const NIGHT = (7 * 60 + 42) * MINUTE
const BUSY = { allow: 38, deny: 3, 'hard-deny': 1, escalate: 2, queued: 1 }
const SAMPLES: Record<number, Sample> = {
  1: { state: 'here' },
  2: { state: 'away', awayFor: 3 * MINUTE },
  3: { state: 'away', awayFor: NIGHT, counts: BUSY },
  4: { state: 'away', awayFor: (27 * 60 + 5) * MINUTE, counts: { allow: 112, deny: 9 } },
  5: { state: 'standby', threads: { waiting: 0, working: 0 } },
  6: { state: 'standby', threads: { waiting: 2, working: 1 } },
  7: { state: 'standby', threads: { waiting: 1, working: 1 }, counts: { allow: 12, deny: 1, escalate: 1 } },
  8: { state: 'away', awayFor: NIGHT, counts: BUSY },
  9: { state: 'away', awayFor: NIGHT, counts: null },
}

const countsOf = (s: Sample): AwayCounts | null =>
  s.counts === null ? null : { allow: 0, deny: 0, reconsider: 0, escalate: 0, 'hard-deny': 0, queued: 0, ...s.counts }

/**
 * Gives the sample input of one preview case, drawn at `now`.
 *
 * @param n - The case number, 1 to 9.
 * @param now - The time of the draw, in ms since the epoch.
 * @returns The input of the presence row, or null for an unknown case.
 * @example
 * previewInput(1, Date.now())?.state // 'here'
 */
export function previewInput(n: number, now: number): PresenceInput | null {
  const s = SAMPLES[n]
  if (s === undefined) return null
  const since = s.awayFor === undefined ? undefined : new Date(now - s.awayFor).toISOString()
  return { state: s.state, ...(since === undefined ? {} : { since }), counts: countsOf(s), threads: s.threads ?? null, now }
}

/**
 * Reads the words of `/shark-preview`: `presence <1-9>` or `presence off`.
 *
 * @example
 * parsePreview('presence 3') // { case: 3 }
 * parsePreview('presence off') // { case: null }
 */
export function parsePreview(args: string): { case: number | null } | { error: 'usage' } {
  const [target, value] = args.trim().split(/\s+/)
  if (target !== 'presence' || value === undefined) return { error: 'usage' }
  if (value === 'off') return { case: null }
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= PREVIEW_CASES ? { case: n } : { error: 'usage' }
}
