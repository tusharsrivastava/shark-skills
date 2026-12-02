/** Gives the file name of a session's marker, as `recordOperatorStart` in health.mjs writes it. */
export const markerName = (sessionId: string) => `${sessionId.replace(/[^\w.-]/g, '_')}.json`

/** Tells if the marker JSON (`.git/shark-health/operator/<session>.json`) names this session. Bad JSON gives `false`. */
export const markerIsFor = (json: string, sessionId: string) => {
  try {
    return (JSON.parse(json) as { session_id?: unknown }).session_id === sessionId
  } catch {
    return false
  }
}
