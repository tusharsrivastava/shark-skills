import type { EngineInterface } from 'claude-code'

import type { Lane } from '../types'

// What the session does now (D-20261201-f25b): the main turn, agents in the background, a prompt that waits for the
// person, or nothing. Facts come from the engine: its `session.state` event and its list of agents.

export type SessionLook = { kind: 'working' | 'background' | 'needs' | 'idle'; text: string; word: 'WORKS' | 'BACKGROUND' | 'NEEDS YOU' | 'READY' }
export type SessionNow = { working: boolean; needsYou: string | null; agents: number; oldest: number | null; now: number }

const LIVE = new Set(['running', 'waiting', 'pending'])

/** The ids of the agents that work now; none when the engine gives no list. */
export async function liveAgents($: EngineInterface): Promise<string[]> {
  try {
    return (await $.agent.list()).filter(a => LIVE.has(a.status)).map(a => a.id)
  } catch {
    return []
  }
}

/** When the oldest of the agents that run now started, or null. Without a row of their ids, the newest running rows: a row whose report was lost stays running for ever. */
export function oldestRunning(lanes: readonly Lane[], live: readonly string[]): number | null {
  const running = lanes.filter(l => l.status === 'running')
  const own = running.filter(l => l.id !== undefined && live.includes(l.id))
  const starts = (own.length > 0 ? own : running).map(l => l.startedAt).sort((a, b) => b - a)
  return starts.slice(0, live.length).at(-1) ?? null
}

/** "20 s", "24 min", "1 h 5 min". */
function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

export function sessionLook(d: SessionNow): SessionLook {
  if (d.needsYou !== null) return { kind: 'needs', text: `needs you: ${d.needsYou}`, word: 'NEEDS YOU' }
  if (d.working) return { kind: 'working', text: 'working', word: 'WORKS' }
  if (d.agents === 0) return { kind: 'idle', text: 'idle', word: 'READY' }
  const age = d.oldest === null ? '' : ` · ${ageText(d.now - d.oldest)}`
  return { kind: 'background', text: `${d.agents} agent${d.agents === 1 ? '' : 's'} in background${age}`, word: 'BACKGROUND' }
}
