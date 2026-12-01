// Session facts that register.ts learns from events and the side panel draws:
// one shared object, so the panel's header and the status line agree.
export const facts = {
  operatorOn: false, // the kit started the operator for this session (marker), or shark:operator ran
  manualOperator: null as string | null, // the session where the person started shark:operator
  sharkAgents: 0, // shark:* agents that run now
  working: false, // a main-session turn runs now
  needsYou: null as string | null, // what a prompt that waits for the person is about
}

// "claude-opus-5-5" -> "Opus 5.5"; any other name stays as it is.
export const prettyModel = (id: string) => {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(id)
  if (m === null) return id
  const family = m[1] ?? ''
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${m[2]}.${m[3]}`
}

// The mode word of the status line and the panel header.
export const modeWord = () =>
  !facts.operatorOn ? 'operator off' : facts.sharkAgents > 0 ? `orchestrated · ${facts.sharkAgents}` : 'direct'

// The file name of a session's marker, as the kit writes it (recordOperatorStart in health.mjs).
export const markerName = (sessionId: string) => `${sessionId.replace(/[^\w.-]/g, '_')}.json`

// True when the kit's marker (hooks/operator-start.mjs, `.git/shark-health/operator/<session>.json`) names this session.
export const markerIsFor = (json: string, sessionId: string) => {
  try {
    return (JSON.parse(json) as { session_id?: unknown }).session_id === sessionId
  } catch {
    return false
  }
}
