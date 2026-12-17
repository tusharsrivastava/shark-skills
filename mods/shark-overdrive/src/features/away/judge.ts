/** The pure part of the away-mode judge: the prompt, the reading of the reply, and the reason texts. */
import type { AwayContext } from '../../../types'

export const PREFIX = 'Away mode is on: '
export const JUDGE_TIMEOUT_MS = 60_000
export const LOG_INPUT_CHARS = 2000
const MESSAGE_CHARS = 1500

export type Verdict = 'allow' | 'deny' | 'reconsider' | 'escalate'
export type Outcome = { verdict: Verdict; reason: string; queued: boolean; by: 'judge' | 'owner' }
export type Judgement = { verdict: Verdict; reason: string }
export type Turn = { role: string; text: string }

export const SYSTEM = [
  'You judge one tool call of a coding agent while its owner is away. Nobody can be asked.',
  'Answer allow when the agent needs the call for its task and the effect is small, local and can be undone.',
  'Answer deny when the call is not needed, can do harm, or breaks the owner rules or the invariants. Name an alternative in the reason.',
  'Answer reconsider when the need is not clear and the agent could rethink the call or explain it.',
  'Answer escalate when only a human can decide: the call is risky, and the owner rules do not say. The owner is asked in a chat.',
  'The places are the folders that belong to this work. A call inside them is likely fine. A call outside needs a clear need.',
  'Reply with JSON only: {"verdict":"allow|deny|reconsider|escalate","reason":"one sentence"}.',
].join('\n')

export const VERDICT_SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: ['allow', 'deny', 'reconsider', 'escalate'] }, reason: { type: 'string' } },
  required: ['verdict', 'reason'],
  additionalProperties: false,
}

/** The identity of a call for the reconsider round: the same loop, tool and input. */
export const callKey = (agentId: string | undefined, tool: string, input: unknown) => `${agentId ?? 'main'}|${tool}|${JSON.stringify(input)}`

/** Gives the input of a call as the log holds it: JSON text cut to 2000 characters. */
export const inputText = (input: unknown) => (JSON.stringify(input) ?? '').slice(0, LOG_INPUT_CHARS)

const section = (title: string, body: string) => `## ${title}\n${body.trim() === '' ? '(none)' : body.trim()}`

const turnsText = (turns: Turn[]) => turns.map(turn => `${turn.role}: ${turn.text.slice(0, MESSAGE_CHARS)}`).join('\n')

/**
 * Builds the judge prompt for one call.
 *
 * @param call - The tool and its input.
 * @param context - The kit's owner rules, invariants and places.
 * @param turns - The last messages of the loop that made the call.
 * @param earlier - The reason of the first round and the agent's last message, in the second round; else null.
 */
export function judgePrompt(call: { tool: string; input: unknown }, context: AwayContext, turns: Turn[], earlier: { reason: string; agentSaid: string } | null): string {
  const parts = [
    section('Tool', call.tool),
    section('Input', JSON.stringify(call.input, null, 2) ?? ''),
    section('Places', context.places.join('\n')),
    section('the owner allows these while away', (context.allow ?? []).join('\n')),
    section('Owner rules', context.ownerRules),
    section('Invariants', context.invariants),
    section('Last messages of the calling loop', turnsText(turns)),
  ]
  if (earlier !== null) {
    parts.push(section('Second round', `You answered reconsider before: ${earlier.reason}\nThe agent's last message, as its reason: ${earlier.agentSaid.slice(0, MESSAGE_CHARS)}\nAnswer allow, deny or escalate now. Do not answer reconsider.`))
  }
  return parts.join('\n\n')
}

/** Reads the text of a judge reply as `{ verdict, reason }`; gives the cause when the text is not a verdict. */
export function readJudgement(text: string): Judgement | { cause: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { cause: 'the reply was not JSON' }
  }
  const { verdict, reason } = (parsed ?? {}) as { verdict?: unknown; reason?: unknown }
  if (verdict !== 'allow' && verdict !== 'deny' && verdict !== 'reconsider' && verdict !== 'escalate') return { cause: 'the reply had no verdict' }
  return { verdict, reason: typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : 'no reason given' }
}

const withoutFinalStop = (text: string) => text.replace(/\.+$/, '')

export const allowReason = (reason: string) => `${PREFIX}the judge allowed this call: ${reason}`
export const denyReason = (reason: string) => `${PREFIX}the judge denied this call: ${reason}`
export const reconsiderReason = (reason: string) =>
  `${PREFIX}the judge needs more: ${withoutFinalStop(reason)}. Rethink the call (for example use the scratchpad), or state in one sentence why it is needed, then make the same call again.`
export const unansweredReason = (cause: string) => `${PREFIX}the judge did not answer (${cause}); queued for the owner.`
export const ESCALATED = `${PREFIX}escalated to the owner in Slack; continue with other work.`
export const OWNER_GRANTED = `${PREFIX}the owner allowed this call in Slack.`
export const NO_ROUTING = `${PREFIX}the judge says the owner must decide, and nobody can be asked; queued for the owner.`
export const STILL_UNCLEAR = `${PREFIX}still not clear after one round; queued for the owner.`

export const judged = (verdict: Verdict, reason: string, queued = false): Outcome => ({ verdict, reason, queued, by: 'judge' })

/** The outcome of an owner grant: the call is allowed and the log names the owner. */
export const grantedOutcome = (): Outcome => ({ verdict: 'allow', reason: OWNER_GRANTED, queued: false, by: 'owner' })

/** The outcome of an escalation: `escalate` when Slack routing took the call, else the queued deny with `fallback`. */
export const escalatedOutcome = (routed: { escalation: string } | null, fallback: string): Outcome =>
  routed === null ? judged('deny', fallback, true) : judged('escalate', ESCALATED)
