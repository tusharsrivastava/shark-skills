/** The owner side of Slack: escalating a call, reading a grant, and sending an agent question to the owner. */
import { awayStatus, presencePeriod, type Presence } from './away'
import { questionRoute, questionText } from '../model/slack'
import { isSlackOn, readSlack, requestOfCall, updateSlack } from './slack-state'
import { tell } from './slack'
import type { EngineInterface as Engine, ToolCheckInput } from 'claude-code'

export const ESCALATION_REASON = 'The away judge could not decide: the owner must.'

/** How a call goes to the owner. `request` is null or absent for the terminal work of the owner. */
export type Escalation = { request?: string | null; reason?: string; kind?: 'call' | 'question'; presence: Presence }

/**
 * Sends a call to the owner in Slack: in the thread of its request, else in the DM thread of the standby or away period.
 *
 * @param call - The tool call that the judge escalated.
 * @param how - The request, the text that the owner reads under the call, the kind, and the standby of the session.
 *   The kind `question` is an agent question: the owner answers in words and a `yes` grants nothing.
 * @returns `{ escalation }`, or null when Slack is off, the call has no thread, or the server refused.
 */
export async function escalateCall($: Engine, call: ToolCheckInput, how: Escalation): Promise<{ escalation: string } | null> {
  if (!isSlackOn()) return null
  const { request = null, reason = ESCALATION_REASON, kind = 'call' } = how
  const period = await presencePeriod($, how.presence)
  const answer = await tell($, 'escalate', {
    ...(call.agentId === undefined ? {} : { agentId: call.agentId }),
    tool: call.tool,
    input: call.input,
    reason,
    kind,
    ...(request === null ? {} : { request }),
    ...(period ?? {}),
  })
  return answer.ok && typeof answer.value.escalation === 'string' ? { escalation: answer.value.escalation } : null
}

/** Sends the call to the owner in the thread of the request of its agent. */
export async function escalateForRequest($: Engine, call: ToolCheckInput, presence: Presence, reason?: string): Promise<{ escalation: string } | null> {
  return escalateCall($, call, { request: requestOfCall(await readSlack($), call.agentId), presence, ...(reason === undefined ? {} : { reason }) })
}

/**
 * Tells whether the owner allowed this same call in Slack. The server spends the grant: it answers true one time.
 *
 * @param call - The tool call that waits for a verdict.
 */
export async function grantedCall($: Engine, call: ToolCheckInput): Promise<boolean> {
  if (!isSlackOn()) return false
  const answer = await tell($, 'grant', { ...(call.agentId === undefined ? {} : { agentId: call.agentId }), tool: call.tool, input: call.input })
  return answer.ok && answer.value.granted === true
}

/**
 * Sends an `AskUserQuestion` call to Slack while away mode is on, or while standby with a request in work, and denies the call.
 *
 * @param call - The `AskUserQuestion` call.
 * @param presence - The standby of this session.
 * @returns The deny result, or null when the question did not go out (the caller then lets the call take its way).
 */
export async function askOwner($: Engine, call: ToolCheckInput, presence: Presence): Promise<{ decision: 'deny'; reason: string } | null> {
  if (!isSlackOn()) return null
  const route = questionRoute({ isAwayOn: (await awayStatus($))?.on === true, isStandby: presence.standby, request: requestOfCall(await readSlack($), call.agentId) })
  if (route === null) return null
  const text = questionText(call.input)
  const sent = await escalateCall($, call, { request: route.request, reason: text, kind: 'question', presence })
  if (sent === null) return null
  await updateSlack($, state => ({ ...state, questions: { ...state.questions, [sent.escalation]: text } }))
  return { decision: 'deny', reason: route.denied }
}
