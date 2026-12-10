/** The presence of the person: here, away, or standby when the Slack link is up. */
import type { AwayStatus } from '../../types'

/** The colour role of a part of the row; the view maps it to a palette colour. */
export type PresenceTone = 'accent' | 'amber' | 'green' | 'coral' | 'steel'
/** The icon of the row; the view maps it to the icon set. */
export type PresenceIcon = 'here' | 'away' | 'standby'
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
  /** The time of the draw, in ms since the epoch. */
  now: number
}
/** One part of the three-part switch. A lit part has a tone; a dim part has none. */
export type SwitchPart = { text: string; tone: PresenceTone | null }
export type Mark = { text: string; tone: PresenceTone }
export type PresenceView = { icon: PresenceIcon; parts: SwitchPart[]; marks: Mark[]; isAway: boolean }
/** The words of the key hint: the press turns away mode to this state. */
export const hintWord = (isAway: boolean) => (isAway ? 'here' : 'away')

/**
 * Gives the time since `since` as `14m`, `2h 14m` or `1d 3h`; gives an empty text when `since` is not a time.
 *
 * @example
 * elapsed('2026-12-10T09:00:00Z', Date.parse('2026-12-10T11:14:00Z')) // '2h 14m'
 */
export function elapsed(since: string | undefined, now: number): string {
  const start = since === undefined ? Number.NaN : Date.parse(since)
  if (Number.isNaN(start)) return ''
  const minutes = Math.max(0, Math.floor((now - start) / 60_000))
  if (minutes >= 24 * 60) return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  return `${minutes}m`
}

/** Gives the away marks: each non-zero count, in the order allowed, denied, escalated, queued. */
function awayMarks(away: AwayStatus | null): Mark[] {
  if (away === null) return []
  const c = away.counts
  const marks: [string, number, PresenceTone][] = [
    ['✓', c.allow, 'green'],
    ['✗', c.deny + c['hard-deny'], 'coral'],
    ['↑', c.escalate, 'amber'],
    ['⏸', c.queued, 'amber'],
  ]
  return marks.filter(([, n]) => n > 0).map(([glyph, n, tone]) => ({ text: `${glyph}${n}`, tone }))
}

function standbyMarks(threads: ThreadCounts | null): Mark[] {
  if (threads === null) return []
  return [
    { text: `◷${threads.waiting} waiting`, tone: 'steel' },
    { text: `▶${threads.working} working`, tone: 'accent' },
  ]
}

/**
 * Gives the parts, the marks and the icon of the presence row.
 *
 * @example
 * presenceOf({ slackUp: false, away: null, awayOn: false, threads: null, now: 0 }).parts.map(p => p.text) // ['● here', '○ away', '○ standby']
 */
export function presenceOf(p: PresenceInput): PresenceView {
  const isAway = p.awayOn || p.away?.on === true
  const standby = p.slackUp
  const time = isAway ? elapsed(p.away?.since, p.now) : ''
  const awayText = `${isAway ? '●' : '○'} away${time === '' ? '' : ` ${time}`}`
  const parts: SwitchPart[] = [
    { text: `${isAway || standby ? '○' : '●'} here`, tone: isAway || standby ? null : 'accent' },
    { text: awayText, tone: isAway ? 'amber' : null },
    { text: `${standby ? '●' : '○'} standby`, tone: standby ? 'accent' : null },
  ]
  const icon: PresenceIcon = standby ? 'standby' : isAway ? 'away' : 'here'
  return { icon, parts, marks: [...(standby ? standbyMarks(p.threads) : []), ...(isAway ? awayMarks(p.away) : [])], isAway }
}

const GAP = 2
const widthOf = (texts: string[]) => texts.join(' '.repeat(GAP)).length

/**
 * Cuts the row to `columns`: the marks go first, then the hint, then the dim parts from the right. A lit part stays.
 *
 * @param columns - The width that is left after the label.
 * @returns The parts, the marks and the hint that stay.
 */
export function fitPresence(view: PresenceView, columns: number): { parts: SwitchPart[]; marks: Mark[]; hint: string | null } {
  const hint = `p: ${hintWord(view.isAway)}`
  const marksText = (marks: Mark[]) => marks.map(m => m.text).join(' ')
  const total = (parts: SwitchPart[], marks: Mark[], hasHint: boolean) => {
    const right = [marksText(marks), hasHint ? hint : ''].filter(t => t !== '')
    return widthOf(parts.map(x => x.text)) + (right.length === 0 ? 0 : GAP + widthOf(right))
  }
  let parts = view.parts
  if (total(parts, view.marks, true) <= columns) return { parts, marks: view.marks, hint }
  if (total(parts, [], true) <= columns) return { parts, marks: [], hint }
  while (total(parts, [], false) > columns && parts.some(x => x.tone === null)) {
    const last = parts.map(x => x.tone).lastIndexOf(null)
    parts = parts.filter((_, i) => i !== last)
  }
  return { parts, marks: [], hint: null }
}

type StoreItem = { repo?: string; state?: string }

/** Counts the requests of one repository that wait for approval and that work. An escalation has no `state` and is left out. */
export function countThreads(items: StoreItem[], repo: string): ThreadCounts {
  const mine = items.filter(i => i.repo === repo)
  return { waiting: mine.filter(i => i.state === 'triaged-wait').length, working: mine.filter(i => i.state === 'working').length }
}
