/** Triage of one Slack post: one model call with no tools, then the verdict to the channel server. */
import { readTriage, triageFailedText, TRIAGE_SCHEMA, TRIAGE_SYSTEM, TRIAGE_TIMEOUT_MS, triagePrompt } from '../../model/slack'
import { tell } from '../../kit/slack'
import type { EngineInterface as Engine } from 'claude-code'

export type Post = { id: string; text: string; channel: string; thread: string }

async function failed($: Engine, post: Post, cause: string): Promise<void> {
  $.ui.log(`shark-overdrive: slack triage of ${post.id} failed: ${cause}`, { to: 'debug' })
  await tell($, 'reply', { channel: post.channel, thread: post.thread, text: triageFailedText(cause) })
}

/**
 * Triages one post and sends the result to the channel server. A failure posts its cause in the thread.
 *
 * @param model - The `awayJudgeModel` setting.
 * @param post - The request id, the post text, and its channel and thread.
 * @param context - For a retriage, the earlier reason and the approver's comment; else null.
 */
export async function triagePost($: Engine, model: string, post: Post, context: { earlier: string; comment: string } | null): Promise<void> {
  try {
    const reply = await $.model.complete({ model, system: TRIAGE_SYSTEM, prompt: triagePrompt(post.text, context), schema: TRIAGE_SCHEMA, timeoutMs: TRIAGE_TIMEOUT_MS, effort: 'low' })
    const triage = reply.isAnswered ? readTriage(reply.text) : { cause: reply.reason }
    if ('cause' in triage) return await failed($, post, triage.cause)
    await tell($, 'triaged', { request: post.id, ...triage })
  } catch (error) {
    await failed($, post, String(error).slice(0, 120))
  }
}
