import { facts } from '../session-facts'
import { markerIsFor, markerName } from '../../model/operator-marker'
import type { EngineInterface } from 'claude-code'
// The operator start. The kit's SessionStart hook (hooks/operator-start.mjs) loads the operator and writes a
// marker in the git folder; the mod reads it, so a compaction or a reload does not turn the mode off.
const MARKERS = 'shark-health/operator'

type Engine = EngineInterface

// True when this session has a marker. No marker or a read failure counts as off.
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

// The kit's hook runs beside session.start and can write the marker after this module read it, so an "off" is read
// again for about 13 s. A turn's end reads it too.
const MARKER_WAITS_MS = [250, 500, 1000, 2000, 4000, 5000]
let markerTimer: { cancel: () => void } | undefined
export function watchMarker($: Engine, step = 0) {
  markerTimer?.cancel()
  markerTimer = undefined
  const wait = MARKER_WAITS_MS[step]
  if (facts.operatorOn || wait === undefined) return
  markerTimer = $.clock.after(wait, () => void operatorMarked($).then(on => {
    if (on) {
      facts.operatorOn = true
      $.ui.invalidate('ui.render')
    }
    watchMarker($, step + 1)
  }))
}
