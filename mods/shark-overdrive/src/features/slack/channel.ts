/** What a prompt from the Slack channel becomes: held for triage, the work prompt of an approved request, or direction. */
import { awayRun, awayStatus } from '../../kit/away'
import { recordDecision, tell } from '../../kit/slack'
import { slackConfig } from '../../kit/slack-state'
import { away } from '../session-facts'
import { decisionText, directionOnEscalation, directionOnRequest, readChannelTag, SERVER, workPrompt, type ChannelTag, type InProgress } from '../../model/slack'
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
  if (away.standby || (await awayStatus($))?.on === true) return
  if ((await awayRun($, ['on'])) === null) $.ui.log('shark-overdrive: away mode did not start for a Slack request', { to: 'debug' })
  else away.on = true
  $.ui.invalidate('ui.render')
}

const titleOf = (text: string) => (text.split('\n')[0] ?? '').slice(0, 60)

async function inProgress($: Engine, others: string[]): Promise<InProgress[]> {
  const held = await Promise.all(others.map(other => requestOf($, other)))
  return held.flatMap(request => (request === null ? [] : [{ id: request.id, title: titleOf(request.text) }]))
}

async function startApproved($: Engine, id: string, working: string[]): Promise<Plan> {
  const request = await requestOf($, id)
  if (request === null) return { drop: `Slack request ${id} is not known to the daemon.` }
  await ensureAway($)
  return { text: workPrompt(request, await inProgress($, working.filter(other => other !== id)), away.standby), request: id }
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

const fromChannelServer = (tag: ChannelTag): boolean => tag.attrs.source === undefined || tag.attrs.source.endsWith(SERVER)

function planPost($: Engine, tag: ChannelTag): Plan | null {
  const { request, channel, thread } = tag.attrs
  if (request === undefined || channel === undefined || thread === undefined) return null
  void triagePost($, judgeModel(), { id: request, text: tag.body, channel, thread }, null)
  return { drop: `Slack post ${request} goes to triage.` }
}

/**
 * Plans what a prompt of the Slack channel server becomes. The sender, the channel, the thread and the request
 * come only from the attributes of the first `<channel …>` tag.
 *
 * @param text - The prompt text that the engine wrote.
 * @param questions - The question text of each escalation that asked one, by escalation id.
 * @param working - The IDs of the requests in work, for the work prompt of an approved request.
 * @returns `{ drop }` for a post that goes to triage or a prompt that cannot be read; `{ text }` for the prompt that the session reads.
 */
export async function planChannelPrompt($: Engine, text: string, questions: Record<string, string>, working: string[] = []): Promise<Plan> {
  const tag = readChannelTag(text)
  if (tag === null || !fromChannelServer(tag)) return { drop: 'A Slack prompt without a channel tag was held.' }
  const { kind, request } = tag.attrs
  const post = kind === 'post' ? planPost($, tag) : null
  if (post) return post
  if (kind === 'approved' && request !== undefined) return startApproved($, request, working)
  if (kind === 'reply') return answerReply($, tag, questions)
  return { drop: `A Slack prompt of kind ${kind ?? 'none'} was held.` }
}
