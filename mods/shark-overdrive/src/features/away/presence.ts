/** One exclusive presence state for this session, chosen with `/shark-presence` or the `p` key of the board. */
import { awayOff, awayRun, awayStatus } from '../../kit/away'
import { PRESENCE_COMMAND, readPresence } from '../../kit/presence'
import { tell } from '../../kit/slack'
import { away, currentState, emptyCounts, facts } from '../session-facts'
import type { PresenceState } from '../../model/presence'
import type { AwayCounts, AwayStatus } from '../../../types'
import { atom, read, update, type EngineInterface as Engine } from 'claude-code'

export const PRESENCE_USAGE = `Usage: /${PRESENCE_COMMAND} [away [--until <ISO time>]|standby|off]. No word: shows the state.`

/** The answer of a presence change: whether it worked, and the text for the person. */
export type PresenceChange = { isOk: boolean; text: string }

let isChanging = false
let isRestoreDone = false

/** The standby of this session in `$.state`, so that a new copy of the mod after a reload finds it. */
const heldStandby = atom({ plugin: 'shark-overdrive', key: 'standby' } as const, { standby: false, since: '' })

const countsText = (counts: AwayCounts) => (Object.keys(counts) as (keyof AwayCounts)[]).map(name => `${name} ${counts[name]}`).join(', ')

async function leaveStandby($: Engine) {
  if (!away.standby) return
  away.standby = false
  await update($, heldStandby, () => ({ standby: false, since: '' }))
  const answer = await tell($, 'role', { role: 'client' })
  if (!answer.ok) $.ui.log(`shark-overdrive: channel role client not set: ${answer.error}`, { to: 'debug' })
}

async function goAway($: Engine, kitArgs: string[]): Promise<PresenceChange> {
  const out = await awayRun($, ['on', ...kitArgs])
  if (out === null) return { isOk: false, text: `/${PRESENCE_COMMAND} away failed; see the debug log.` }
  await leaveStandby($)
  away.on = true
  const { since, notice } = JSON.parse(out) as Partial<AwayStatus>
  return { isOk: true, text: [`Presence: away since ${since ?? 'now'}.`, notice].filter(Boolean).join(' ') }
}

async function goHere($: Engine): Promise<PresenceChange> {
  const wasOn = (await awayStatus($))?.on === true || away.on
  const out = wasOn ? await awayOff($) : ''
  if (out === null) return { isOk: false, text: `/${PRESENCE_COMMAND} off failed; see the debug log.` }
  await leaveStandby($)
  away.on = false
  return { isOk: true, text: out === '' ? 'Presence: here.' : out }
}

async function goStandby($: Engine): Promise<PresenceChange> {
  const answer = await tell($, 'role', { role: 'standby' })
  if (!answer.ok) return { isOk: false, text: `/${PRESENCE_COMMAND} standby failed: the channel server answered ${answer.error}. Is Slack set up?` }
  if ((away.on || (await awayStatus($))?.on === true) && (await awayRun($, ['off'])) === null) $.ui.log('shark-overdrive: away mode did not stop for standby', { to: 'debug' })
  away.on = false
  away.standby = true
  away.standbySince = new Date().toISOString()
  away.tally = emptyCounts()
  await update($, heldStandby, () => ({ standby: true, since: away.standbySince }))
  return { isOk: true, text: 'Presence: standby. This session judges its own permission asks and serves the team posts of this repository.' }
}

/**
 * Restores the standby of this session in a new copy of the mod, one time for each copy: a reload makes such a copy.
 * It sets the channel role again, so the status line gets the state of the Slack link.
 *
 * @example await restoreStandby($) // at the first draw of the status line
 */
export async function restoreStandby($: Engine): Promise<void> {
  if (isRestoreDone) return
  isRestoreDone = true
  const held = await read($, heldStandby)
  if (!held.standby || away.standby) return
  const answer = await tell($, 'role', { role: 'standby' })
  if (!answer.ok) return void $.ui.log(`shark-overdrive: standby not restored: ${answer.error}`, { to: 'debug' })
  away.standby = true
  away.standbySince = held.since
  facts.presence = await readPresence($, true)
  $.ui.invalidate('ui.render')
}

/**
 * Moves this session to one presence state. It ends a preview of the row first and reads the presence data again at the end.
 *
 * @param target - The state to enter. `away` runs the kit; `here` runs the kit off when away is on; `standby` sets the role of the channel server.
 * @param kitArgs - Extra words for the kit `away.mjs on`, such as `--until <ISO time>`.
 * @returns Whether it worked and the text for the person. After away mode goes off, the text is the kit digest.
 */
export async function setPresence($: Engine, target: PresenceState, kitArgs: string[] = []): Promise<PresenceChange> {
  if (isChanging) return { isOk: false, text: 'A presence change is already running.' }
  isChanging = true
  try {
    facts.presencePreview = null
    const done = target === 'away' ? await goAway($, kitArgs) : target === 'standby' ? await goStandby($) : await goHere($)
    $.ui.log(`shark-overdrive: presence ${target} ${done.isOk ? 'set' : 'failed'}`, { to: 'debug' })
    facts.presence = await readPresence($, away.standby)
    $.ui.invalidate('ui.render')
    return done
  } finally {
    isChanging = false
  }
}

async function describe($: Engine): Promise<string> {
  const state = currentState()
  if (state === 'here') return 'Presence: here.'
  if (state === 'standby') return `Presence: standby since ${away.standbySince}. This session: ${countsText(away.tally)}.`
  const status = await awayStatus($)
  return status === null ? 'Presence: away. The kit did not answer.' : `Presence: away since ${status.since ?? 'now'}. ${countsText(status.counts)}.`
}

/** Answers `/shark-presence`: a word moves to that state, no word shows the state and the counts. */
export async function answerPresence($: Engine, args: string): Promise<{ text: string }> {
  const [word, ...rest] = args.trim().split(/\s+/).filter(part => part !== '')
  if (word === undefined) return { text: await describe($) }
  if (word === 'away') return { text: (await setPresence($, 'away', rest)).text }
  if (word === 'standby' && rest.length === 0) return { text: (await setPresence($, 'standby')).text }
  if (word === 'off' && rest.length === 0) return { text: (await setPresence($, 'here')).text }
  return { text: PRESENCE_USAGE }
}
