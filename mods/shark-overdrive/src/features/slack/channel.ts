/** What a prompt from the Slack channel becomes: held for triage, the work prompt of an approved request, or direction. */
import { awayRun, awayStatus } from '../away/kit'
import { away } from '../away/state'
import { recordDecision } from '../../kit/slack'
import { decisionText, directionOnEscalation, directionOnRequest, readChannelTag, SERVER, workPrompt, type ChannelTag } from '../../model/slack'
import { slackConfig } from './state'
import { tell } from './tell'
import { triagePost } from './triage'
import type { EngineInterface as Engine } from 'claude-code'

/** What a channel prompt becomes: `drop` (held), or `text` for the session, with the request that the text starts. */
export type Plan = { drop: string } | { text: string; request?: string }

type Held = { id: string; text: string; state?: string; channel?: string; thread?: string; triage?: { reason?: string } | null; approver?: string | null; notes?: string | null }

const judgeModel = () => slackConfig.value?.judgeModel ?? 'opus'

async function requestOf($: Engine, id: string): Promise<Held | null> {
  const answer = await tell($, 'request', { id })
  return answer.ok ? ((answer.value.request as Held | null) ?? null) : null
}

async function ensureAway($: Engine): Promise<void> {
  if ((await awayStatus($))?.on === true) return
  if ((await awayRun($, ['on'])) === null) $.ui.log('shark-overdrive: away mode did not start for a Slack request', { to: 'debug' })
  else away.on = true
  $.ui.invalidate('ui.render')
}

async function startApproved($: Engine, id: string): Promise<Plan> {
  const request = await requestOf($, id)
  if (request === null) return { drop: `Slack request ${id} is not known to the daemon.` }
  await ensureAway($)
  return { text: workPrompt(request), request: id }
}

async function answerReply($: Engine, tag: ChannelTag, questions: Record<string, string>): Promise<Plan> {
  const { request, escalation, channel, thread, user } = tag.attrs
  const text = tag.body.trim()
  if (escalation !== undefined) {
    const question = questions[escalation]
    if (question === undefined) return { text: directionOnEscalation(escalation, text) }
    await recordDecision($, question, text)
    return { text: decisionText(escalation, text) }
  }
  if (request === undefined) return { drop: 'A Slack reply without a request or an escalation was held.' }
  const held = await requestOf($, request)
  if (held?.state !== 'triaged-wait') return { text: directionOnRequest(request, user, text) }
  const post = { id: request, text: held.text, channel: held.channel ?? channel ?? '', thread: held.thread ?? thread ?? '' }
  void triagePost($, judgeModel(), post, { earlier: held.triage?.reason ?? '', comment: text })
  return { drop: `Slack request ${request} goes to triage again.` }
}

/**
 * Plans what a prompt of the Slack channel server becomes. The sender, the channel, the thread and the request
 * come only from the attributes of the first `<channel …>` tag.
 *
 * @param text - The prompt text that the engine wrote.
 * @param questions - The question text of each escalation that asked one, by escalation id.
 * @returns `{ drop }` for a post that goes to triage or a prompt that cannot be read; `{ text }` for the prompt that the session reads.
 */
export async function planChannelPrompt($: Engine, text: string, questions: Record<string, string>): Promise<Plan> {
  const tag = readChannelTag(text)
  if (tag === null || (tag.attrs.source !== undefined && !tag.attrs.source.endsWith(SERVER))) return { drop: 'A Slack prompt without a channel tag was held.' }
  const { kind, request, channel, thread } = tag.attrs
  if (kind === 'post' && request !== undefined && channel !== undefined && thread !== undefined) {
    void triagePost($, judgeModel(), { id: request, text: tag.body, channel, thread }, null)
    return { drop: `Slack post ${request} goes to triage.` }
  }
  if (kind === 'approved' && request !== undefined) return startApproved($, request)
  if (kind === 'reply') return answerReply($, tag, questions)
  return { drop: `A Slack prompt of kind ${kind ?? 'none'} was held.` }
}
