import { facts } from '../session-facts'
import { markerIsFor, markerName } from '../../model/operator-marker'
import type { EngineInterface } from 'claude-code'

const MARKERS = 'shark-health/operator'

type Engine = EngineInterface

/**
 * Tells if this session has an operator marker, as the kit's SessionStart hook writes it in the git folder.
 *
 * @returns `false` when there is no marker or the read fails.
 */
export async function operatorMarked($: Engine) {
  try {
    const root = await $.session.root()
    const ran = await $.process.run(['git', 'rev-parse', '--git-path', MARKERS], { cwd: root })
    if (ran.exitCode !== 0) return false
    const dir = ran.stdout.trim()
    const session = await $.session.id()
    const file = `${dir.startsWith('/') ? dir : `${root}/${dir}`}/${markerName(session)}`
    return markerIsFor(await $.fs.read(file), session)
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
