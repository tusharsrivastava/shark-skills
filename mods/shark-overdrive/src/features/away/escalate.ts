/** The two hook points that the Slack feature fills: asking the owner about a call, and reading the owner's grant. */
import type { EngineInterface as Engine, ToolCheckInput } from 'claude-code'

/**
 * Sends the call to the owner in Slack.
 *
 * @param _$ - The engine.
 * @param _call - The tool call that the judge could not decide.
 * @returns `{ escalation }` with the id of the request, or null when no Slack routing is available.
 *
 * @remarks The Slack feature replaces this body. The default has no routing.
 */
export async function escalateToOwner(_$: Engine, _call: ToolCheckInput): Promise<{ escalation: string } | null> {
  return null
}

/**
 * Tells whether the owner has allowed this same call in Slack.
 *
 * @param _$ - The engine.
 * @param _call - The tool call that waits for a verdict.
 * @returns True only when the owner granted exactly this call.
 *
 * @remarks The Slack feature replaces this body. The default grants nothing.
 */
export async function ownerGrant(_$: Engine, _call: ToolCheckInput): Promise<boolean> {
  return false
}
