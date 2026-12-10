/**
 * The away-mode feature: while the kit's away state is on, each tool call whose permission verdict is `ask` goes to
 * one model call that answers allow, deny, reconsider or escalate. Nobody is asked. The `/shark-away` command runs the kit.
 */
import { escalateToOwner, ownerGrant } from './escalate'
import { awayContext, awayLog, awayRun, awayStatus } from '../../kit/away'
import {
  allowReason, callKey, denyReason, escalatedOutcome, grantedOutcome, inputText, judged, JUDGE_TIMEOUT_MS, judgePrompt, NO_ROUTING, readJudgement, reconsiderReason, STILL_UNCLEAR,
  SYSTEM, unansweredReason, VERDICT_SCHEMA, type Outcome, type Turn,
} from './judge'
import { away } from '../session-facts'
import type { AwayCounts, AwayLogEntry, AwayStatus } from '../../../types'
import type { EngineInterface as Engine, On, ToolCheckInput } from 'claude-code'

const COMMAND = 'shark-away'
const USAGE = `Usage: /${COMMAND} on [--until <ISO time>], off, status.`
const LOOP_MESSAGES = 3

/** The reason of the first round for each call that got `reconsider`: lost at a reload, as the spec says. */
const reconsidered = new Map<string, string>()
const REMEMBERED_ALLOWS = 100
/** The allow reason of the last 100 allowed calls by call id: `tool.run` adds it to the context of the call. */
const allowed = new Map<string, string>()

function rememberAllow(toolUseId: string, reason: string) {
  allowed.set(toolUseId, reason)
  if (allowed.size > REMEMBERED_ALLOWS) allowed.delete(allowed.keys().next().value as string)
}

function setAway($: Engine, isOn: boolean) {
  if (away.on === isOn) return
  away.on = isOn
  $.ui.invalidate('ui.render')
}

async function loopTurns($: Engine, agentId: string | undefined): Promise<Turn[]> {
  const rows = await $.session.messages({ agentId, last: LOOP_MESSAGES })
  return Array.isArray(rows) ? rows.map(row => ({ role: row.role, text: row.text })) : []
}

async function askJudge($: Engine, model: string, prompt: string) {
  const reply = await $.model.complete({ model, system: SYSTEM, prompt, schema: VERDICT_SCHEMA, timeoutMs: JUDGE_TIMEOUT_MS, effort: 'low' })
  return reply.isAnswered ? readJudgement(reply.text) : { cause: reply.reason }
}

/** Sends the call to the owner when Slack routing answers; else gives the queued deny that `fallback` names. */
async function escalate($: Engine, e: ToolCheckInput, fallback: string, reason: string): Promise<Outcome> {
  const routed = await escalateToOwner($, e, reason)
  if (routed !== null) $.ui.log(`shark-overdrive: away mode escalated a ${e.tool} call to the owner: ${routed.escalation}`, { to: 'debug' })
  return escalatedOutcome(routed, fallback)
}

/** Gives the outcome of one call. A failure of the judge is a queued deny, never an allow. */
async function decide($: Engine, model: string, e: ToolCheckInput): Promise<Outcome> {
  const key = callKey(e.agentId, e.tool, e.input)
  const firstReason = reconsidered.get(key)
  reconsidered.delete(key)
  try {
    const turns = await loopTurns($, e.agentId)
    const agentSaid = [...turns].reverse().find(turn => turn.role === 'assistant')?.text ?? ''
    const earlier = firstReason === undefined ? null : { reason: firstReason, agentSaid }
    const prompt = judgePrompt({ tool: e.tool, input: e.input }, await awayContext($), turns, earlier)
    const answer = await askJudge($, model, prompt)
    if ('cause' in answer) return judged('deny', unansweredReason(answer.cause), true)
    if (answer.verdict === 'allow') return judged('allow', allowReason(answer.reason))
    if (answer.verdict === 'deny') return judged('deny', denyReason(answer.reason))
    if (answer.verdict === 'escalate') return await escalate($, e, NO_ROUTING, answer.reason)
    if (earlier !== null) return await escalate($, e, STILL_UNCLEAR, answer.reason)
    reconsidered.set(key, answer.reason)
    return judged('reconsider', reconsiderReason(answer.reason))
  } catch (error) {
    return judged('deny', unansweredReason(String(error).slice(0, 120)), true)
  }
}

/** Tells whether the owner allowed this call in Slack. A failed check reads as no grant. */
async function granted($: Engine, e: ToolCheckInput): Promise<boolean> {
  try {
    return await ownerGrant($, e)
  } catch (error) {
    $.ui.log(`shark-overdrive: away owner grant not read: ${String(error)}`, { to: 'debug' })
    return false
  }
}

async function judgeAsk($: Engine, model: string, e: ToolCheckInput, status: AwayStatus) {
  const outcome: Outcome = (await granted($, e)) ? grantedOutcome() : await decide($, model, e)
  const entry: AwayLogEntry = {
    at: new Date().toISOString(),
    period: status.since ?? '',
    ...(e.agentId === undefined ? {} : { agentId: e.agentId }),
    tool: e.tool,
    input: inputText(e.input),
    verdict: outcome.verdict,
    queued: outcome.queued,
    reason: outcome.reason,
    by: outcome.by,
  }
  await awayLog($, entry)
  if (outcome.queued) $.ui.log(`shark-overdrive: away mode queued a ${e.tool} call: ${outcome.reason}`)
  if (outcome.verdict !== 'allow') return { decision: 'deny' as const, reason: outcome.reason }
  if (e.tool_use_id !== undefined) rememberAllow(e.tool_use_id, outcome.reason)
  return { decision: 'allow' as const, reason: outcome.reason }
}

const countsText = (counts: AwayCounts) => (Object.keys(counts) as (keyof AwayCounts)[]).map(name => `${name} ${counts[name]}`).join(', ')

const stateText = (state: Omit<AwayStatus, 'counts'>) =>
  `Away mode is ${state.on ? `on since ${state.since ?? 'now'}${state.until === undefined ? '' : ` until ${state.until}`}` : 'off'}`

async function answerCommand($: Engine, args: string): Promise<{ text: string }> {
  const [word, ...rest] = args.trim().split(/\s+/).filter(part => part !== '')
  if (word !== 'on' && word !== 'off' && word !== 'status') return { text: USAGE }
  if (word === 'status') {
    const status = await awayStatus($)
    if (status === null) return { text: 'Away mode: the kit did not answer.' }
    setAway($, status.on)
    return { text: `${stateText(status)}. ${countsText(status.counts)}.` }
  }
  const out = await awayRun($, [word, ...rest])
  if (out === null) return { text: `/${COMMAND} ${word} failed; see the debug log.` }
  setAway($, word === 'on')
  return { text: word === 'on' ? `${stateText(JSON.parse(out) as Omit<AwayStatus, 'counts'>)}.` : out }
}

/** Reads the away state at the session start, so the status badge is right, and registers the `/shark-away` command. */
export async function startAway($: Engine) {
  try {
    await $.command.register({ name: COMMAND, description: 'Away mode: a judge answers each permission prompt while you are away', argumentHint: '[on [--until <ISO time>]|off|status]' })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${COMMAND} not registered: ${String(error)}`)
  }
  setAway($, (await awayStatus($))?.on === true)
}

/**
 * Registers the away judge, its allow note and the `/shark-away` command.
 *
 * @param on - The engine's event registrar.
 * @param model - The `awayJudgeModel` setting.
 */
export const registerAway = (on: On, model: string) => {
  on('tool.check', async ($, e, next) => {
    const core = await next(e)
    if (core.decision !== 'ask') return core
    const status = await awayStatus($)
    setAway($, status?.on === true)
    return status?.on === true ? judgeAsk($, model, e, status) : core
  }).catch(($, e, next) => next(e))

  on('tool.run', async ($, e, next) => {
    const done = await next(e)
    const note = e.tool_use_id === undefined ? undefined : allowed.get(e.tool_use_id)
    if (note === undefined || done.deny !== undefined) return done
    return { ...done, context: [...(done.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, ($, e) => answerCommand($, e.args)).catch(() => ({ text: `/${COMMAND} failed; see the debug log.` }))
}
