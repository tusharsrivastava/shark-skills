import { endedLanes, namedLanes, startedLanes } from '../../model/lanes'
import type { Lane } from '../../../types'
import type { EngineInterface } from 'claude-code'
import { updateLanes } from './state'

type Engine = EngineInterface
let laneTimer: { cancel: () => void } | undefined


// Called from the module's agent.spawn hook for each agent.
export async function laneStarted($: Engine, d: { type: string; goal: string; token: string; resumed?: string }) {
  await updateLanes($, list => startedLanes(list, { ...d, at: Date.now() }))
  // Keep the elapsed minutes moving while a lane runs.
  if (laneTimer === undefined) laneTimer = $.clock.every(15_000, () => $.ui.invalidate('ui.render'))
}

// The spawn answer gives the row its agent's id.
export async function laneNamed($: Engine, token: string, id: string) {
  await updateLanes($, list => namedLanes(list, token, id))
}

// Called from the module's agent.report hook, and for a spawn that started no agent.
export async function laneEnded($: Engine, d: { agentId?: string; token?: string; type: string; status: 'completed' | 'failed' | 'stopped' }) {
  const list = await updateLanes($, prev => endedLanes(prev, { ...d, at: Date.now() }))
  if (Array.isArray(list) && !list.some((l: Lane) => l.status === 'running')) {
    laneTimer?.cancel()
    laneTimer = undefined
  }
}
