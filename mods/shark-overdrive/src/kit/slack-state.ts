import { atom, read, update, type EngineInterface } from 'claude-code'
import type { SlackSettings } from './slack'
import type { SlackState } from '../../types'

/** What the Slack feature keeps in `$.state`, so that a reload of the mod loses nothing: the requests in work, the request of each work agent and the open question of each escalation. */
const slackState = atom({ plugin: 'shark-overdrive', key: 'slack' } as const, { requests: [], agents: {}, questions: {} } as SlackState, { shape: 'slack-2' })

export function readSlack($: EngineInterface) {
  return read($, slackState)
}
export function updateSlack($: EngineInterface, change: (value: SlackState) => SlackState) {
  return update($, slackState, change)
}

/** Adds a request to the requests in work. A request that is already there stays once. */
export const addRequest = (state: SlackState, id: string): SlackState => (state.requests.includes(id) ? state : { ...state, requests: [...state.requests, id] })

/** Removes one request, and the agents that work on it, from the Slack state. The other requests stay. */
export const removeRequest = (state: SlackState, id: string | undefined): SlackState => ({
  ...state,
  requests: state.requests.filter(other => other !== id),
  agents: Object.fromEntries(Object.entries(state.agents).filter(([, owner]) => owner !== id)),
})

/**
 * Finds the request that a tool call belongs to.
 *
 * @param state - The Slack state.
 * @param agentId - The `agentId` of the call, or undefined for the main session.
 * @returns The request of that agent; the only request in work for the main session; else null (the DM thread).
 */
export const requestOfCall = (state: SlackState, agentId: string | undefined): string | null =>
  agentId === undefined ? (state.requests.length === 1 ? (state.requests[0] ?? null) : null) : (state.agents[agentId] ?? null)

/** Links a started agent to the request in work that its prompt names, so that its escalations go to that thread. */
export async function noteAgent($: EngineInterface, prompt: string, agentId: string) {
  const request = (await readSlack($)).requests.find(id => prompt.includes(id))
  if (request !== undefined) await updateSlack($, state => ({ ...state, agents: { ...state.agents, [agentId]: request } }))
}

export type SlackConfig = SlackSettings & { judgeModel: string }

/** The settings of this copy of the mod. The entry sets them once, when it registers the feature. */
export const slackConfig: { value: SlackConfig | null } = { value: null }

export const isSlackOn = () => slackConfig.value?.slack === true
