import type { PlayerAnswer } from '../kit/player'
import type { PresenceRead } from '../kit/presence'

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
}

/** Gives the mode word of the status line and the panel header. */
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'


/** The away state of this session as the mod last read it from the kit: the status line badge reads it. */
export const away = { on: false }
