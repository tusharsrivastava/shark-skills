/** What the session does now: the main turn, agents in the background, a prompt that waits for the person, or nothing. */
import type { Lane } from '../../types'

export type SessionLook = { kind: 'working' | 'background' | 'needs' | 'idle'; text: string; word: 'WORKS' | 'BACKGROUND' | 'NEEDS YOU' | 'READY' }
export type SessionNow = { working: boolean; needsYou: string | null; agents: number; oldest: number | null; now: number }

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

/** Gives the look of the session. The facts come from the `session.state` event and the list of agents of the engine (D-20261201-f25b). */
export function sessionLook(d: SessionNow): SessionLook {
  if (d.needsYou !== null) return { kind: 'needs', text: `needs you: ${d.needsYou}`, word: 'NEEDS YOU' }
  if (d.working) return { kind: 'working', text: 'working', word: 'WORKS' }
  if (d.agents === 0) return { kind: 'idle', text: 'idle', word: 'READY' }
  const age = d.oldest === null ? '' : ` · ${ageText(d.now - d.oldest)}`
  return { kind: 'background', text: `${d.agents} agent${d.agents === 1 ? '' : 's'} in background${age}`, word: 'BACKGROUND' }
}
