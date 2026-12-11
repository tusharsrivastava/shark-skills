/** Step two of the Slack triage: a read-only agent that reads the repository and answers with the triage JSON. */
import { slackConfig } from '../../kit/slack-state'
import { TRIAGE_SYSTEM, TRIAGE_TIMEOUT_MS } from '../../model/slack'
import type { EngineInterface as Engine, On } from 'claude-code'

const AGENT_NAME = 'shark-triage'
const AGENT_TYPE = new RegExp(`:${AGENT_NAME}$`)
const READ_TOOLS = ['Read', 'Grep', 'Glob'] as const
const MAX_TURNS = 30
const MAX_OPEN_ANSWERS = 100
const OUTSIDE_REASON = 'triage reads only the project'

export type AgentAnswer = { isAnswered: true; text: string } | { isAnswered: false; reason: string }
type Slot = { promise: Promise<string>; resolve: (text: string) => void }

const triageAgents = new Set<string>()
const slots = new Map<string, Slot>()

function slotOf(agentId: string): Slot {
  const known = slots.get(agentId)
  if (known) return known
  let resolveText: (text: string) => void = () => undefined
  const promise = new Promise<string>(done => { resolveText = done })
  if (slots.size >= MAX_OPEN_ANSWERS) slots.delete(slots.keys().next().value as string)
  const slot = { promise, resolve: resolveText }
  slots.set(agentId, slot)
  return slot
}

/** Reads a list setting that is a comma or space separated text or a list of names. */
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[\s,]+/)).filter(name => name !== '')

/** Gives the skill names of the `slackTriageSkills` setting. */
export const triageSkills = (): string[] => listOf((slackConfig.value as Record<string, unknown> | null)?.slackTriageSkills)

/** Drops the names of skills that the session does not list; keeps all of them when the session gives no listing. */
async function knownSkills($: Engine, names: string[]): Promise<string[]> {
  if (names.length === 0) return names
  let listed: string[] | undefined
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    listed = usage.context.breakdown?.skills?.skillFrontmatter.map(skill => skill.name)
  } catch {
    listed = undefined
  }
  if (listed === undefined) return names
  const known = names.filter(name => listed.includes(name))
  for (const name of names.filter(name => !known.includes(name))) $.ui.log(`shark-overdrive: slack triage skill ${name} is not known and was dropped`, { to: 'debug' })
  return known
}

async function agentType($: Engine, model: string): Promise<string> {
  const skills = await knownSkills($, triageSkills())
  const { agent } = await $.agent.register({ name: AGENT_NAME, description: 'Triages one Slack post by reading the repository', prompt: TRIAGE_SYSTEM, tools: READ_TOOLS, model, skills, maxTurns: MAX_TURNS })
  return agent
}

async function stop($: Engine, agentId: string): Promise<void> {
  try {
    await $.tool.call({ tool: 'TaskStop', task_id: agentId })
  } catch (error) {
    $.ui.log(`shark-overdrive: slack triage agent ${agentId} was not stopped: ${String(error)}`, { to: 'debug' })
  }
}

/**
 * Runs the triage agent on a prompt and waits for its final answer.
 *
 * @param model - The `awayJudgeModel` setting.
 * @param prompt - The triage prompt, with the post in a quoted block.
 * @param timeoutMs - How long to wait for the answer before the agent is stopped.
 * @returns The final text of the agent, or the reason that there is none.
 */
export async function runTriageAgent($: Engine, model: string, prompt: string, timeoutMs = TRIAGE_TIMEOUT_MS): Promise<AgentAnswer> {
  const subagentType = await agentType($, model)
  const started = await $.agent.spawn({ prompt, subagentType, cwd: await $.session.root(), description: 'Triage a Slack post' })
  if (started.agentId === undefined) return { isAnswered: false, reason: started.deny ?? 'the triage agent did not start' }
  triageAgents.add(started.agentId)
  const slot = slotOf(started.agentId)
  let timer: { cancel: () => void } | undefined
  const late = new Promise<null>(done => { timer = $.clock.after(timeoutMs, () => done(null)) })
  const text = await Promise.race([slot.promise, late])
  timer?.cancel()
  slots.delete(started.agentId)
  triageAgents.delete(started.agentId)
  if (text !== null) return { isAnswered: true, text }
  await stop($, started.agentId)
  return { isAnswered: false, reason: 'the triage agent gave no answer in time' }
}

const PATH_FIELDS = ['file_path', 'path'] as const

/** Gives the absolute path of `path` under `root` with `.` and `..` folded away. */
function resolve(root: string, path: string): string {
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${root}/${path}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** Tells whether a Read, Grep or Glob input names a path outside the root; gives that path or null. */
export function pathOutside(input: unknown, root: string): string | null {
  const fields = (input ?? {}) as Record<string, unknown>
  const named = PATH_FIELDS.map(field => fields[field])
  if (typeof fields.pattern === 'string' && /^\/|(^|\/)\.\.(\/|$)/.test(fields.pattern)) named.push(fields.pattern)
  for (const path of named) {
    if (typeof path !== 'string') continue
    const full = resolve(root, path)
    if (full !== root && !full.startsWith(`${root}/`)) return path
  }
  return null
}

/**
 * Registers the hooks of the triage agent: its answer, its path limit, and its hiding from the model.
 *
 * @param on - The engine's event registrar.
 */
export function registerTriageAgent(on: On) {
  on('agent.report', { subagentType: AGENT_TYPE }, async ($, e) => {
    slotOf(e.agentId).resolve(e.status === 'completed' ? e.text : '')
    return { consumed: 'the report of the Slack triage agent goes to the triage' }
  }).catch(($, e, next) => next(e))

  on('tool.check', { tool: /^(Read|Grep|Glob)$/ }, async ($, e, next) => {
    if (e.agentId === undefined || !triageAgents.has(e.agentId)) return next(e)
    const outside = pathOutside(e.input, await $.session.root())
    if (outside === null) return next(e)
    $.ui.log(`shark-overdrive: slack triage agent ${e.agentId} was denied ${e.tool} of ${outside}`, { to: 'debug' })
    return { decision: 'deny', reason: OUTSIDE_REASON }
  }).catch(($, e, next) => next(e))

  on('agent.offer', async ($, e, next) => (e.agent.endsWith(`:${AGENT_NAME}`) ? { isOffered: false } : next(e))).catch(($, e, next) => next(e))
}
