/** The presence of the person for this session: here, away, or standby (this session serves the team and judges its own asks). */
import type { AwayCounts } from '../../types'

/** The colour role of a part of the row; the view maps it to a palette colour. */
export type PresenceTone = 'accent' | 'amber' | 'green' | 'coral' | 'steel' | 'orange' | 'violet' | 'bright'
/** The one state of the row; it is also the key of the row icon. */
export type PresenceState = 'here' | 'away' | 'standby'
export type ThreadCounts = { waiting: number; working: number }
export type PresenceInput = {
  state: PresenceState
  /** When away began, as an ISO time; empty or missing shows no elapsed time. */
  since?: string
  /** The judge counts of the state, or null when they were not read. */
  counts: AwayCounts | null
  /** The waiting and working requests of this repository, or null when the store was not read. */
  threads: ThreadCounts | null
  /** The time of the draw, in ms since the epoch. */
  now: number
}
/** One coloured piece of the row. A null tone is the muted colour. The lead is the separator before the text, drawn dim. */
export type Seg = { text: string; tone: PresenceTone | null; lead?: string }
/** The row: its icon, state word, the words after it, and the state that the `p` key moves to. */
export type PresenceView = { icon: PresenceState; state: Seg; words: Seg[]; toggleTo: 'here' | 'away' }

/** Gives the state of this session: standby wins, then the kit's away flag, else here. */
export const presenceStateOf = (flags: { standby: boolean; awayOn: boolean }): PresenceState => (flags.standby ? 'standby' : flags.awayOn ? 'away' : 'here')

/** Gives the state that the `p` key moves to: here goes to away; away and standby go to here. */
export const pressedState = (state: PresenceState): 'here' | 'away' => (state === 'here' ? 'away' : 'here')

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

/** Gives the judge words, each non-zero count in the order allowed, denied, escalated, waiting for you. */
function judgeWords(counts: AwayCounts): Seg[] {
  const queued = counts.queued
  const words: [number, string, PresenceTone][] = [
    [counts.allow, `${counts.allow} allowed`, 'green'],
    [counts.deny + counts['hard-deny'], `${counts.deny + counts['hard-deny']} denied`, 'coral'],
    [counts.escalate, `${counts.escalate} escalated`, 'violet'],
    [queued, `${queued} waiting for you`, 'bright'],
  ]
  return words.filter(([n]) => n > 0).map(([, text, tone]) => ({ text, tone }))
}

const NOT_READ: Seg = { text: 'counts not read', tone: null }

function standbyWords(threads: ThreadCounts | null): Seg[] {
  if (threads === null) return [NOT_READ]
  const { waiting, working } = threads
  if (waiting === 0 && working === 0) return [{ text: 'no team requests', tone: null }]
  return [
    ...(waiting > 0 ? [{ text: `${waiting} waiting for approval`, tone: 'steel' as const }] : []),
    ...(working > 0 ? [{ text: `${working} in progress`, tone: 'accent' as const }] : []),
  ]
}

/**
 * Gives the icon, the state word, the words after it and the key hint of the presence row.
 *
 * @example
 * presenceOf({ state: 'here', counts: null, threads: null, now: 0 }).state.text // 'here'
 */
export function presenceOf(p: PresenceInput): PresenceView {
  const toggleTo = pressedState(p.state)
  const judge = p.counts === null ? [] : judgeWords(p.counts)
  if (p.state === 'here') return { icon: 'here', state: { text: 'here', tone: 'steel' }, words: [], toggleTo }
  if (p.state === 'standby') {
    const team = standbyWords(p.threads)
    return { icon: 'standby', state: { text: 'standby', tone: 'orange' }, words: [...team, ...judge], toggleTo }
  }
  const time = elapsed(p.since, p.now)
  return { icon: 'away', state: { text: time === '' ? 'away' : `away ${time}`, tone: 'amber' }, words: p.counts === null ? [NOT_READ] : judge, toggleTo }
}

const GAP = 2
const SEP = ' · '
const lengthOf = (seg: Seg) => (seg.lead ?? '').length + seg.text.length
const widthOf = (segs: Seg[]) => segs.reduce((sum, seg) => sum + lengthOf(seg), 0)
const joined = (words: Seg[], isFirstBare: boolean): Seg[] => words.map((w, i) => (isFirstBare && i === 0 ? w : { ...w, lead: SEP }))

/** What stays of the row after the cut: the first line, the second line and the hint. */
export type PresenceFit = { first: Seg[]; second: Seg[]; hint: string | null }

/** Takes words from the front while the joined line stays within `room`; the first word of a bare line has no separator. */
function takeWords(words: Seg[], room: number, used: number, isBare: boolean): { taken: Seg[]; rest: Seg[] } {
  let width = used
  let count = 0
  for (const piece of joined(words, isBare)) {
    if (width + lengthOf(piece) > room) break
    width += lengthOf(piece)
    count += 1
  }
  return { taken: joined(words.slice(0, count), isBare), rest: words.slice(count) }
}

/**
 * Cuts the row to `columns`. One line when all fits. Else the words continue on a second line, cut from the right at
 * whole words. The hint drops before the state word is cut.
 *
 * @param columns - The width that is left after the label.
 * @returns The first line (state word and words), the second line (words, no leading separator) and the hint that stays.
 */
export function fitPresence(view: PresenceView, columns: number): PresenceFit {
  const { state } = view
  const hint = `p: ${view.toggleTo}`
  const all = joined(view.words, false)
  if (widthOf([state, ...all]) + GAP + hint.length <= columns) return { first: [state, ...all], second: [], hint }
  const keptHint = state.text.length + GAP + hint.length <= columns ? hint : null
  const room = columns - (keptHint === null ? 0 : GAP + hint.length)
  const onFirst = takeWords(view.words, room, state.text.length, false)
  const onSecond = takeWords(onFirst.rest, columns, 0, true)
  return { first: [state, ...onFirst.taken], second: onSecond.taken, hint: keptHint }
}

type StoreItem = { repo?: string; state?: string }

/** Counts the requests of one repository that wait for approval and that work. An escalation has no `state` and is left out. */
export function countThreads(items: StoreItem[], repo: string): ThreadCounts {
  const mine = items.filter(i => i.repo === repo)
  return { waiting: mine.filter(i => i.state === 'triaged-wait').length, working: mine.filter(i => i.state === 'working').length }
}
