import { callSlack } from '../../kit/slack'
import { facts } from '../session-facts'
import type { EngineInterface as Engine } from 'claude-code'

/**
 * Calls a tool of the channel server and sets the status word from the answer: `slack` after an answer, `slack down` after none.
 *
 * @param tool - The tool name.
 * @param args - The tool arguments.
 * @returns The answer of `callSlack`.
 */
export async function tell($: Engine, tool: string, args: Record<string, unknown>) {
  const answer = await callSlack($, tool, args)
  facts.slack = answer.ok || (answer.error !== 'daemon-down' && answer.error !== 'unanswered') ? 'up' : 'down'
  return answer
}
