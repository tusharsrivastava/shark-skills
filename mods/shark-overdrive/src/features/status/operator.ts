import { facts } from '../session-facts'
import { findHealthScript } from '../../kit/locate'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

/**
 * Tells if the kit started the operator for this session (`health.mjs operator status`).
 *
 * @returns `false` when the kit says off, or when the kit is not found or fails.
 */
export async function operatorMarked($: Engine) {
  try {
    const script = await findHealthScript($)
    if (script === null) return false
    const ran = await $.process.run(['node', script, 'operator', 'status', '--session', await $.session.id(), '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return (JSON.parse(ran.stdout) as { operator?: { on?: boolean } }).operator?.on === true
  } catch {
    return false
  }
}

const LATE_MARKER_RETRY_WAITS_MS = [250, 500, 1000, 2000, 4000, 5000]
let markerTimer: { cancel: () => void } | undefined
/** Reads the marker again after each wait of `LATE_MARKER_RETRY_WAITS_MS` until the operator mode is on. */
export function watchMarker($: Engine, step = 0) {
  markerTimer?.cancel()
  markerTimer = undefined
  const wait = LATE_MARKER_RETRY_WAITS_MS[step]
  if (facts.operatorOn || wait === undefined) return
  markerTimer = $.clock.after(wait, () => void operatorMarked($).then(on => {
    if (on) {
      facts.operatorOn = true
      $.ui.invalidate('ui.render')
    }
    watchMarker($, step + 1)
  }))
}
