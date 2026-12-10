import type { PlayerAnswer } from '../kit/player'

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
  /** The Slack channel: `off` (setting off), `up` (the server answered last), `down` (the server or the daemon did not answer). */
  slack: 'off' as 'off' | 'up' | 'down',
  /** True once this copy of the board has checked at its first draw whether a grade runs and needs a follow. */
  isGradeFollowChecked: false,
}

/** Gives the mode word of the status line and the panel header. */
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'

