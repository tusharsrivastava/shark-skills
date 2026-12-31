/** The calls of the mod to the `shark-slack` channel server, to the routing file and to the kit's `decisions.mjs`. */
import { SERVER_ID, routingFile } from '../model/slack'
import { sharkDataDir } from './locate'
import type { EngineInterface as Engine } from 'claude-code'

const KIT_MS = 10_000
const DECISIONS_SCRIPT = 'skills/handoff/scripts/decisions.mjs'

export type SlackSettings = { slack: boolean; slackOwner: string; slackChannels: string; slackAllow: string; slackApprovers: string; slackParallel: number; slackTriageSkills: string }
/** The status word of the channel: `off` (setting off), `up` (the server answered last), `down` (the server or the daemon did not answer). */
export const slackLink = { state: 'off' as 'off' | 'up' | 'down' }

export type SlackAnswer = { ok: true; value: Record<string, unknown> } | { ok: false; error: string }

/**
 * Calls one tool of the channel server and reads its JSON answer. The error `daemon-down` or `unanswered` means that the server is down.
 *
 * @param tool - The tool name: reply, post, triaged, request, escalate, grant, done or alert.
 * @param args - The tool arguments.
 * @returns `{ ok: true, value }` or `{ ok: false, error }`; never throws.
 */
export async function callSlack($: Engine, tool: string, args: Record<string, unknown>): Promise<SlackAnswer> {
  try {
    const result = await $.mcp.call(SERVER_ID, tool, args)
    const first = result.content[0]
    const parsed = (first?.type === 'text' && typeof first.text === 'string' ? JSON.parse(first.text) : {}) as Record<string, unknown>
    if (result.isError) {
      const error = String(parsed.error ?? 'error')
      $.ui.log(`shark-overdrive: slack ${tool} failed: ${error}: ${String(parsed.message ?? '').slice(0, 200)}`, { to: 'debug' })
      return { ok: false, error }
    }
    return { ok: true, value: parsed }
  } catch (error) {
    $.ui.log(`shark-overdrive: slack ${tool} not answered: ${String(error)}`, { to: 'debug' })
    return { ok: false, error: 'unanswered' }
  }
}

/** Gives the data folder of the Slack daemon: `SHARK_SLACK_HOME`, else the Application Support folder. */
export async function slackHome($: Engine): Promise<string> {
  const set = await $.env.get('SHARK_SLACK_HOME')
  if (set !== undefined && set !== '') return set
  return `${(await $.env.get('HOME')) ?? ''}/Library/Application Support/shark-slack`
}

/** Writes `routing.json` for a channel server that the plugin did not give the settings. A failed write is logged. */
export async function writeRouting($: Engine, settings: SlackSettings): Promise<void> {
  try {
    await $.fs.write(`${await slackHome($)}/routing.json`, JSON.stringify(routingFile(settings)))
  } catch (error) {
    $.ui.log(`shark-overdrive: slack routing file not written: ${String(error)}`, { to: 'debug' })
  }
}

/** Records a question and the owner's answer with `decisions.mjs decide`. Gives true when the kit took it. */
export async function recordDecision($: Engine, question: string, answer: string): Promise<boolean> {
  try {
    const kit = await sharkDataDir($)
    if (kit === null) return false
    const ran = await $.process.run(['node', `${kit.root}/${DECISIONS_SCRIPT}`, 'decide', '--question', question, '--answer', answer, '--by', 'owner'], { cwd: await $.session.root(), timeoutMs: KIT_MS })
    if (ran.exitCode !== 0) $.ui.log(`shark-overdrive: decisions decide exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`, { to: 'debug' })
    return ran.exitCode === 0
  } catch (error) {
    $.ui.log(`shark-overdrive: decision not recorded: ${String(error)}`, { to: 'debug' })
    return false
  }
}

/**
 * Calls a tool of the channel server and sets the status word from the answer: `up` after an answer, `down` after none.
 *
 * @param tool - The tool name.
 * @param args - The tool arguments.
 * @returns The answer of `callSlack`.
 */
export async function tell($: Engine, tool: string, args: Record<string, unknown>): Promise<SlackAnswer> {
  const answer = await callSlack($, tool, args)
  slackLink.state = answer.ok || (answer.error !== 'daemon-down' && answer.error !== 'unanswered') ? 'up' : 'down'
  return answer
}
