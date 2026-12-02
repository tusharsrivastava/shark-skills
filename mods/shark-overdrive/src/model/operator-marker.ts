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
