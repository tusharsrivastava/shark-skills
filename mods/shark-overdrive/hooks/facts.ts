// Session facts that register.ts learns from events and the side panel draws:
// one shared object, so the panel's header and the status line agree.
export const facts = {
  operatorOn: false, // the kit started the operator for this session (marker), or shark:operator ran
  manualOperator: null as string | null, // the session where the person started shark:operator
  sharkAgents: 0, // shark:* agents that run now
  working: false, // a main-session turn runs now
  needsYou: null as string | null, // what a prompt that waits for the person is about
}


// The mode word of the status line and the panel header.
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'

