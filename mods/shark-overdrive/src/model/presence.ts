/** The presence of the person: here, away, or standby when the Slack link is up. */
import type { AwayStatus } from '../../types'

/** The tone of the row; the view maps it to a colour. */
export type PresenceTone = 'quiet' | 'away' | 'standby'
export type ThreadCounts = { waiting: number; working: number }
export type PresenceInput = {
  /** True when the Slack link answered last. */
  slackUp: boolean
  /** The away status from the kit, or null when it was not read. */
  away: AwayStatus | null
  /** True when the mod holds the away flag, also when the kit status is missing. */
  awayOn: boolean
  /** The waiting and working requests of this repository, or null when the store was not read. */
  threads: ThreadCounts | null
}

const clock = (iso: string) => {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? '' : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

/** Gives the away words: the start time, then each non-zero count. */
function awayWords(away: AwayStatus | null): string {
  if (away === null) return 'away'
  const c = away.counts
  const time = away.since === undefined ? '' : clock(away.since)
  const counts = [
    [c.allow, 'allowed'],
    [c.deny + c['hard-deny'], 'denied'],
    [c.escalate, 'escalated'],
    [c.queued, 'queued'],
  ] as const
  return [`away${time === '' ? '' : ` since ${time}`}`, ...counts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`)].join(' · ')
}

/**
 * Gives the text and the tone of the presence row.
 *
 * @example
 * presenceOf({ slackUp: true, away: null, awayOn: false, threads: { waiting: 2, working: 1 } }).text // 'standby · 2 waiting · 1 working'
 */
export function presenceOf(p: PresenceInput): { text: string; tone: PresenceTone } {
  const isAway = p.awayOn || p.away?.on === true
  if (!p.slackUp) return isAway ? { text: awayWords(p.away), tone: 'away' } : { text: 'here', tone: 'quiet' }
  const standby = p.threads === null ? 'standby' : `standby · ${p.threads.waiting} waiting · ${p.threads.working} working`
  return { text: isAway ? `${standby} · ${awayWords(p.away)}` : standby, tone: 'standby' }
}

type StoreItem = { repo?: string; state?: string }

/** Counts the requests of one repository that wait for approval and that work. An escalation has no `state` and is left out. */
export function countThreads(items: StoreItem[], repo: string): ThreadCounts {
  const mine = items.filter(i => i.repo === repo)
  return { waiting: mine.filter(i => i.state === 'triaged-wait').length, working: mine.filter(i => i.state === 'working').length }
}
