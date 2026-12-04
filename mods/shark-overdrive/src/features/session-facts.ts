/** The session facts that the events set and that the status line and the side panel read. */
export const facts = {
  operatorOn: false,
  manualOperator: null as string | null,
  sharkAgents: 0,
  working: false,
  needsYou: null as string | null,
}

/** Gives the mode word of the status line and the panel header. */
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'

