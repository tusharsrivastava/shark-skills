import type { PlayerAnswer } from '../kit/player'
import type { PresenceRead } from '../kit/presence'
import { presenceStateOf, type PresenceState } from '../model/presence'
import type { AwayCounts } from '../../types'

/** The session facts that the events set and that the status line and the side panel read. */
export const facts = {
  operatorOn: false,
  manualOperator: null as string | null,
  sharkAgents: 0,
  working: false,
  needsYou: null as string | null,
  /** The music player: `null` when the setting is off, else its settings and the last answer of the player. */
  music: null as null | { playlist: string; cache: string; answer: PlayerAnswer | null; frame: number },
  /** True once this copy of the mod has started the player work, from `session.start` or from its first board draw. */
  isMusicStarted: false,
  /** True once this copy of the board has checked at its first draw whether a grade runs and needs a follow. */
  isGradeFollowChecked: false,
  /** The away status and the thread counts of the last board refresh; the presence row reads them. */
  presence: { away: null, threads: null } as PresenceRead,
  /** The preview case that `/shark-preview presence <n>` draws in the presence row, or null for the live data. */
  presencePreview: null as number | null,
}

/** Gives the mode word of the status line and the panel header. */
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'


/** Gives a judge tally with every count at zero. */
export const emptyCounts = (): AwayCounts => ({ allow: 0, deny: 0, reconsider: 0, escalate: 0, 'hard-deny': 0, queued: 0 })

/**
 * The presence of this session. `on` is the kit's away flag for this session as the mod last read it. `standby` is this
 * session's own flag: it judges its own asks and serves the team posts. `tally` counts the verdicts of this session.
 */
export const away = { on: false, standby: false, standbySince: '', tally: emptyCounts() }

/** Gives the presence state of this session from the flags the mod holds. */
export const currentState = (): PresenceState => presenceStateOf({ standby: away.standby, awayOn: away.on || facts.presence.away?.on === true })
