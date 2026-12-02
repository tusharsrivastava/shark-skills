import type { EngineInterface } from 'claude-code'

const LIVE = new Set(['running', 'waiting', 'pending'])

/** The ids of the agents that work now; none when the engine gives no list. */
export async function liveAgents($: EngineInterface): Promise<string[]> {
  try {
    return (await $.agent.list()).filter(a => LIVE.has(a.status)).map(a => a.id)
  } catch {
    return []
  }
}
