/**
 * The Slack output interceptor: while the session is standby or away, the final answer of each main-loop turn goes to the request thread, to the owner DM, or nowhere.
 * The terminal shows each answer as before.
 */
import { presencePeriod } from '../../kit/away'
import { tell } from '../../kit/slack'
import { checkServerCodeOnce } from '../../kit/slack-code'
import { isSlackOn, readSlack, slackConfig } from '../../kit/slack-state'
import { originOf, readRoute, routeMessage, routePrompt, ROUTE_SCHEMA, ROUTE_SYSTEM, ROUTE_TIMEOUT_MS, type RouteMessage, type TurnOrigin } from '../../model/route'
import { SERVER } from '../../model/slack'
import { away } from '../session-facts'
import { inProgress, requestOf } from './channel'
import type { EngineInterface as Engine, On } from 'claude-code'

/** What the interceptor keeps for the current main-loop turn: where it started, and whether the session already sent to Slack. */
type Turn = { origin: TurnOrigin | null; sent: boolean }

type Target = { kind: 'thread'; channel: string; thread: string } | { kind: 'dm'; since: string; period?: 'standby' }

const SENDING_TOOL = new RegExp(`${SERVER}.*__(reply|post|done|escalate)$`)
const judgeModel = () => slackConfig.value?.judgeModel ?? 'opus'

function logCause($: Engine, cause: string): void {
  $.ui.log(`shark-overdrive: route not decided: ${cause}`, { to: 'debug' })
}

async function dmTarget($: Engine): Promise<Target | string> {
  const period = await presencePeriod($, away)
  return period === null ? 'the presence period has no start' : { kind: 'dm', ...period }
}

async function threadTarget($: Engine, id: string, requests: string[]): Promise<Target | string> {
  const held = requests.includes(id) ? await requestOf($, id) : null
  if (held?.channel && held.thread) return { kind: 'thread', channel: held.channel, thread: held.thread }
  return dmTarget($)
}

async function chooseTarget($: Engine, answer: string): Promise<Target | string | null> {
  const requests = (await readSlack($)).requests
  const reply = await $.model.complete({
    model: judgeModel(),
    system: ROUTE_SYSTEM,
    prompt: routePrompt({ answer, isStandby: away.standby, requests: await inProgress($, requests) }),
    schema: ROUTE_SCHEMA,
    timeoutMs: ROUTE_TIMEOUT_MS,
    effort: 'low',
  })
  const choice = reply.isAnswered ? readRoute(reply.text) : { cause: 'the model did not answer' }
  if ('cause' in choice) return choice.cause
  if (choice.route === 'none') return null
  return choice.route === 'thread' ? threadTarget($, choice.request, requests) : dmTarget($)
}

async function send($: Engine, target: Target, message: RouteMessage): Promise<void> {
  const attachment = message.attachment === undefined ? {} : { attachment: message.attachment }
  const answer =
    target.kind === 'thread'
      ? await tell($, 'reply', { channel: target.channel, thread: target.thread, text: message.text, ...attachment })
      : await tell($, 'post', { to: 'dm', since: target.since, ...(target.period === undefined ? {} : { period: target.period }), text: message.text, ...attachment })
  $.ui.log(`shark-overdrive: route to ${target.kind} ${answer.ok ? 'sent' : `failed: ${answer.error}`}`, { to: 'debug' })
}

const sendsNothing = (e: { answer: string; reason: string }, ended: Turn) =>
  !isSlackOn() || (!away.on && !away.standby) || e.reason !== 'answer' || ended.sent || e.answer.trim() === ''

/** Sends the final answer of one main-loop turn to Slack, or nowhere. A failure is logged and sends nothing. */
async function routeAnswer($: Engine, e: { answer: string; reason: string }, ended: Turn): Promise<void> {
  if (sendsNothing(e, ended)) return
  try {
    const target = ended.origin?.kind === 'thread' ? ended.origin : await chooseTarget($, e.answer)
    if (target === null) return
    if (typeof target === 'string') return logCause($, target)
    await send($, target, routeMessage(e.answer))
  } catch (error) {
    logCause($, String(error).slice(0, 120))
  }
}

/**
 * Registers the hooks of the interceptor: the origin of each turn at `prompt.submit`, the sends of the session at `tool.run`, and the route at `turn.complete`.
 *
 * @param on - The engine's event registrar.
 */
export function registerRoute(on: On): void {
  let turn: Turn = { origin: null, sent: false }

  on('prompt.submit', { origin: { kind: /./ } }, async ($, e, next) => {
    const done = await next(e)
    if (e.turnId === undefined && !('drop' in done)) turn = { origin: originOf(e.origin, e.text), sent: false }
    return done
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: SENDING_TOOL }, async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && done.deny === undefined && done.isError !== true) turn.sent = true
    return done
  }).catch(($, e, next) => next(e))

  on('turn.complete', { reason: /./ }, async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done
    const ended = turn
    turn = { origin: null, sent: false }
    $.session.waitUntil(routeAnswer($, e, ended), { label: 'slack route' })
    $.session.waitUntil(checkServerCodeOnce($), { label: 'slack server code' })
    return done
  }).catch(($, e, next) => next(e))
}
