/** The two hook points that the Slack feature fills: asking the owner about a call, and reading the owner's grant. */
import { escalateForRequest, grantedCall } from '../../kit/slack-owner'
import { away } from '../session-facts'
import type { EngineInterface as Engine, ToolCheckInput } from 'claude-code'

/**
 * Sends the call to the owner in Slack.
 *
 * @param $ - The engine.
 * @param call - The tool call that the judge could not decide.
 * @param reason - The reason of the judge. The owner reads it under the call.
 * @returns `{ escalation }` with the id of the request, or null when no Slack routing is available.
 *
 * @remarks The body delegates to the Slack feature. With Slack off it answers null.
 */
export async function escalateToOwner($: Engine, call: ToolCheckInput, reason: string): Promise<{ escalation: string } | null> {
  return escalateForRequest($, call, away, reason)
}

/**
 * Tells whether the owner has allowed this same call in Slack.
 *
 * @param $ - The engine.
 * @param call - The tool call that waits for a verdict.
 * @returns True only when the owner granted exactly this call.
 *
 * @remarks The body delegates to the Slack feature. With Slack off it grants nothing.
 */
export async function ownerGrant($: Engine, call: ToolCheckInput): Promise<boolean> {
  return grantedCall($, call)
}
