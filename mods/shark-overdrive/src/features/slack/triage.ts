/** Triage of one Slack post in two steps: a safety check with no tools, then a read-only agent. The verdict goes to the channel server. */
import { readSafety, readTriage, SAFETY_SCHEMA, SAFETY_TIMEOUT_MS, safetyPrompt, triageFailedText, triagePrompt, unsafeTriage } from '../../model/slack'
import { tell } from '../../kit/slack'
import { runTriageAgent } from './triage-agent'
import type { EngineInterface as Engine } from 'claude-code'

export type Post = { id: string; text: string; channel: string; thread: string }

async function failed($: Engine, post: Post, cause: string): Promise<void> {
  $.ui.log(`shark-overdrive: slack triage of ${post.id} failed: ${cause}`, { to: 'debug' })
  await tell($, 'reply', { channel: post.channel, thread: post.thread, text: triageFailedText(cause) })
}

/** Step one: asks the model with no tools whether the post is safe. Gives the verdict, or the cause that there is none. */
async function checkSafety($: Engine, model: string, post: Post, comment: string | null) {
  const reply = await $.model.complete({ model, prompt: safetyPrompt(post.text, comment), schema: SAFETY_SCHEMA, timeoutMs: SAFETY_TIMEOUT_MS, effort: 'low' })
  return reply.isAnswered ? readSafety(reply.text) : { cause: 'the safety check did not answer' }
}

/**
 * Triages one post and sends the result to the channel server. An unsafe post is denied and starts no agent. A failure posts its cause in the thread.
 *
 * @param model - The `awayJudgeModel` setting.
 * @param post - The request id, the post text, and its channel and thread.
 * @param context - For a retriage, the earlier reason and the approver's comment; else null.
 * @param agentTimeoutMs - How long the triage agent may take.
 */
export async function triagePost($: Engine, model: string, post: Post, context: { earlier: string; comment: string } | null, agentTimeoutMs?: number): Promise<void> {
  try {
    const safety = await checkSafety($, model, post, context?.comment ?? null)
    if ('cause' in safety) return await failed($, post, safety.cause)
    if (!safety.safe) return void (await tell($, 'triaged', { request: post.id, ...unsafeTriage(safety.reason) }))
    const reply = await runTriageAgent($, model, triagePrompt(post.text, context), agentTimeoutMs)
    const triage = reply.isAnswered ? readTriage(reply.text) : { cause: reply.reason }
    if ('cause' in triage) return await failed($, post, triage.cause)
    await tell($, 'triaged', { request: post.id, ...triage })
  } catch (error) {
    await failed($, post, String(error).slice(0, 120))
  }
}
