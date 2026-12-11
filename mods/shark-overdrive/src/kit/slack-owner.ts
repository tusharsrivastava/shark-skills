/** The owner side of Slack: escalating a call, reading a grant, and sending an agent question to the owner. */
import { awayStatus } from './away'
import { questionRoute, questionText } from '../model/slack'
import { isSlackOn, readSlack, requestOfCall, updateSlack } from './slack-state'
import { tell } from './slack'
import type { EngineInterface as Engine, ToolCheckInput } from 'claude-code'

export const ESCALATION_REASON = 'The away judge could not decide: the owner must.'

/**
 * Sends a call to the owner in Slack: in the thread of its request, else in the DM thread of the away period.
 *
 * @param call - The tool call that the away judge escalated.
 * @param request - The request that the call belongs to, or null for the terminal work of the owner.
 * @param reason - The text that the owner reads under the call.
 * @param kind - `question` for an agent question: the owner answers in words and a `yes` grants nothing.
 * @returns `{ escalation }`, or null when Slack is off, away mode is off, or the server refused.
 */
export async function escalateCall($: Engine, call: ToolCheckInput, request: string | null, reason: string = ESCALATION_REASON, kind: 'call' | 'question' = 'call'): Promise<{ escalation: string } | null> {
  if (!isSlackOn()) return null
  const since = (await awayStatus($))?.since
  const answer = await tell($, 'escalate', {
    ...(call.agentId === undefined ? {} : { agentId: call.agentId }),
    tool: call.tool,
    input: call.input,
    reason,
    kind,
    ...(request === null ? {} : { request }),
    ...(since === undefined ? {} : { since }),
  })
  return answer.ok && typeof answer.value.escalation === 'string' ? { escalation: answer.value.escalation } : null
}

/** Sends the call to the owner in the thread of the request of its agent. */
export async function escalateForRequest($: Engine, call: ToolCheckInput, reason?: string): Promise<{ escalation: string } | null> {
  return escalateCall($, call, requestOfCall(await readSlack($), call.agentId), reason)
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
 * @param isStandby - True when this session is standby.
 * @returns The deny result, or null when the question did not go out (the caller then lets the call take its way).
 */
export async function askOwner($: Engine, call: ToolCheckInput, isStandby: boolean): Promise<{ decision: 'deny'; reason: string } | null> {
  if (!isSlackOn()) return null
  const route = questionRoute({ isAwayOn: (await awayStatus($))?.on === true, isStandby, request: requestOfCall(await readSlack($), call.agentId) })
  if (route === null) return null
  const text = questionText(call.input)
  const sent = await escalateCall($, call, route.request, text, 'question')
  if (sent === null) return null
  await updateSlack($, state => ({ ...state, questions: { ...state.questions, [sent.escalation]: text } }))
  return { decision: 'deny', reason: route.denied }
}
