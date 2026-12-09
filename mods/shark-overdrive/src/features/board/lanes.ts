import { endedLanes, namedLanes, startedLanes } from '../../model/lanes'
import type { Lane } from '../../../types'
import type { EngineInterface as Engine } from 'claude-code'
import { updateLanes } from './state'

const ELAPSED_REDRAW_MS = 15_000
let laneTimer: { cancel: () => void } | undefined

/** Adds a running lane for a spawned agent. */
export async function laneStarted($: Engine, d: { type: string; goal: string; token: string; resumed?: string }) {
  await updateLanes($, list => startedLanes(list, { ...d, at: Date.now() }))
  startLaneTimer($)
}

function startLaneTimer($: Engine) {
  if (laneTimer === undefined) laneTimer = $.clock.every(ELAPSED_REDRAW_MS, () => $.ui.invalidate('ui.render'))
}

/** Starts the lane redraw timer of this copy when a lane runs and none runs yet: an options reload leaves such a copy. */
export function resumeLaneTimer($: Engine, lanes: Lane[]) {
  if (lanes.some(l => l.status === 'running')) startLaneTimer($)
}

/** Gives the lane of a spawn token the id of its agent. */
export async function laneNamed($: Engine, token: string, id: string) {
  await updateLanes($, list => namedLanes(list, token, id))
}

/** Ends the lane of an agent report, or of a spawn that started no agent. */
export async function laneEnded($: Engine, d: { agentId?: string; token?: string; type: string; status: 'completed' | 'failed' | 'stopped' }) {
  const list = await updateLanes($, prev => endedLanes(prev, { ...d, at: Date.now() }))
  if (Array.isArray(list) && !list.some((l: Lane) => l.status === 'running')) {
    laneTimer?.cancel()
    laneTimer = undefined
  }
}
