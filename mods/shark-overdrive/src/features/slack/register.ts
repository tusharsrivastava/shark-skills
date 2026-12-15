/**
 * The Slack feature: it holds the raw posts of the channel server, triages them in two steps (a safety check, then a read-only agent), starts approved work,
 * and sends the owner's escalations, questions, digest and login alerts to Slack. With the setting off, it registers nothing.
 */
import { awayStatus, takeAwayReport } from '../../kit/away'
import { PRESENCE_COMMAND } from '../../kit/presence'
import { slackLink, tell, writeRouting } from '../../kit/slack'
import { askOwner } from '../../kit/slack-owner'
import { recordServerBuild, resetServerCheck } from '../../kit/slack-code'
import { away } from '../session-facts'
import { addRequest, readSlack, removeRequest, slackConfig, updateSlack, type SlackConfig } from '../../kit/slack-state'
import { isSlackOrigin, planAsContext, SERVER } from '../../model/slack'
import { planChannelPrompt } from './channel'
import { registerRoute } from './route'
import { registerTriageAgent } from './triage-agent'
import type { EngineInterface as Engine, On } from 'claude-code'

/** Reads the `request` argument of a `done` call, flat on the event or under `input`. */
const requestArg = (e: object): string | undefined => {
  const flat = e as { request?: string; input?: { request?: string } }
  return flat.request ?? flat.input?.request
}

const DONE_TOOL = new RegExp(`${SERVER}.*__done$`)

async function hostName($: Engine): Promise<string> {
  try {
    const ran = await $.process.run(['hostname'], { timeoutMs: 3000 })
    return ran.exitCode === 0 && ran.stdout.trim() !== '' ? ran.stdout.trim() : 'this machine'
  } catch {
    return 'this machine'
  }
}

/** Opens the DM thread of the away period that just started, so that the owner sees its root at once. */
async function openAwayThread($: Engine) {
  const status = await awayStatus($)
  if (status?.on !== true || status.since === undefined) return
  const answer = await tell($, 'post', { to: 'dm', since: status.since, text: 'Away mode is on.', start: true })
  if (!answer.ok) $.ui.log(`shark-overdrive: away thread not opened: ${answer.error}`, { to: 'debug' })
}

/** Writes the routing file, keeps the channel build of the session start, probes the channel server, and sets the status word. Does nothing when the setting is off. */
export async function startSlack($: Engine) {
  const config = slackConfig.value
  if (config === null || !config.slack) {
    slackLink.state = 'off'
    return
  }
  await writeRouting($, config)
  await recordServerBuild($)
  await tell($, 'request', { id: 'status' })
  $.ui.invalidate('ui.render')
}

/**
 * Registers the Slack hooks for the session.
 *
 * @param on - The engine's event registrar.
 * @param config - The Slack settings and the `awayJudgeModel`.
 */
export const registerSlack = (on: On, config: SlackConfig) => {
  slackConfig.value = config
  if (!config.slack) return
  resetServerCheck()
  registerTriageAgent(on)
  registerRoute(on)

  on('prompt.submit', { origin: { kind: 'channel' } }, async ($, e, next) => {
    if (!isSlackOrigin(e.origin)) return next(e)
    const held = await readSlack($)
    const plan = await planChannelPrompt($, e.text, held.questions, held.requests)
    if ('drop' in plan) return { drop: plan.drop }
    if (plan.request !== undefined) await updateSlack($, state => addRequest(state, plan.request ?? ''))
    return next(planAsContext(e, plan.text))
  }).catch(($, e) => ({ drop: 'A Slack prompt failed in shark-overdrive and was held; see the debug log.' }))

  on('tool.check', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    return (await askOwner($, e, away)) ?? next(e)
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: DONE_TOOL }, async ($, e, next) => {
    const done = await next(e)
    await updateSlack($, state => removeRequest(state, requestArg(e)))
    return done
  }).catch(($, e, next) => next(e))

  on('command.run', { command: PRESENCE_COMMAND }, async ($, e, next) => {
    const word = e.args.trim().split(/\s+/)[0]
    const since = word === 'off' ? (await awayStatus($))?.since : undefined
    const done = await next(e)
    if (word === 'away') await openAwayThread($)
    const report = takeAwayReport()
    if (since !== undefined) await tell($, 'post', { to: 'dm', since, text: done.text, ...(report === null ? {} : { report }) })
    return done
  }).catch(($, e, next) => next(e))

  on('classic.StopFailure', async ($, e, next) => {
    if (e.error === 'authentication_failed') await tell($, 'alert', { text: `Claude needs /login on ${await hostName($)}; work is stopped.` })
    return next(e)
  }).catch(($, e, next) => next(e))
}
