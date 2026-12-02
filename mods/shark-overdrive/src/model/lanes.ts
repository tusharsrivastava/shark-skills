import type { Lane } from '../../types'

// The rows of the agents, as plain lists. A row is named by its agent's id. Before the spawn answer it has a token, so
// that the answer, or a refusal, finds its own row. A resumed agent goes on in its row with its first start
// (D-20261201-6fba).

type Started = { type: string; goal: string; at: number; token: string; resumed?: string }
type Ended = { agentId?: string; token?: string; type: string; status: 'completed' | 'failed' | 'stopped'; at: number }

const KEPT = 5 // the ended rows that stay in the list

export function startedLanes(list: readonly Lane[], d: Started): Lane[] {
  const isResumed = (l: Lane) => d.resumed !== undefined && l.id === d.resumed
  if (list.some(isResumed)) {
    return list.map(l => (isResumed(l) ? { type: l.type, goal: l.goal, startedAt: l.startedAt, status: 'running' as const, id: l.id } : l))
  }
  const kept = list.filter((l, i) => l.status === 'running' || i >= list.length - KEPT)
  const name = d.resumed === undefined ? { token: d.token } : { id: d.resumed }
  return [...kept, { type: d.type, goal: d.goal, startedAt: d.at, status: 'running', ...name }]
}

/** The spawn answer: the row of the token gets the id of its agent. */
export function namedLanes(list: readonly Lane[], token: string, id: string): Lane[] {
  return list.map(l => {
    if (l.token !== token) return l
    const { token: _token, ...rest } = l
    return { ...rest, id }
  })
}

/** Which row ends: the one of the agent or the token, else the oldest running row of the type that has no id yet. */
function endingRow(list: readonly Lane[], d: Ended): number {
  const isOwn = (l: Lane) => (d.agentId !== undefined && l.id === d.agentId) || (d.token !== undefined && l.token === d.token)
  const own = list.findIndex(l => l.status === 'running' && isOwn(l))
  return own >= 0 || list.some(isOwn) ? own : list.findIndex(l => l.status === 'running' && l.type === d.type && l.id === undefined)
}

export function endedLanes(list: readonly Lane[], d: Ended): Lane[] {
  const at = endingRow(list, d)
  return list.map((l, i) => (i === at ? { ...l, status: d.status, endedAt: d.at } : l))
}
