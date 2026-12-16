/**
 * The task tools (D-20261216-56cc): typed calls for the model that run the kit's tasks.mjs, so that work on an item
 * starts in the store and the item leaves the Backlog when the work starts, not when it closes.
 */
import { refreshBoardIfOpen } from './open'
import { runTasks } from '../../kit/tasks'
import type { EngineInterface as Engine, On } from 'claude-code'

type Input = Record<string, unknown>
type Tool = { name: string; description: string; properties: Record<string, { type: 'string'; description: string }>; required: string[]; args: (e: Input) => string[]; writes: boolean }

const ID = { type: 'string', description: 'The item id, for example T-20261216-aaaa.' } as const
const REASON = { type: 'string', description: 'Why: what is done, or why the work pauses.' } as const

const TOOLS: Tool[] = [
  {
    name: 'task_start',
    description: 'Mark a task store item as started before you work on it: it moves to the top of Next. Use it for each Next, Queue or Backlog item that you start.',
    properties: { id: ID },
    required: ['id'],
    args: e => ['start', String(e.id)],
    writes: true,
  },
  {
    name: 'task_stop',
    description: 'Mark a started task store item as not started when the work pauses; it stays in Next.',
    properties: { id: ID, reason: REASON },
    required: ['id', 'reason'],
    args: e => ['stop', String(e.id), '--reason', String(e.reason)],
    writes: true,
  },
  {
    name: 'task_close',
    description: 'Close a task store item that is done, with the reason and the commit that finished it.',
    properties: { id: ID, reason: REASON, commit: { type: 'string', description: 'The commit sha that finished the item.' } },
    required: ['id', 'reason'],
    args: e => ['close', String(e.id), '--reason', String(e.reason), ...(typeof e.commit === 'string' && e.commit !== '' ? ['--commit', e.commit] : [])],
    writes: true,
  },
  {
    name: 'task_list',
    description: 'List the open task store items as JSON: id, list (next, queue, backlog), title, detail, and started when work on it started.',
    properties: {},
    required: [],
    args: () => ['list', '--open', '--json'],
    writes: false,
  },
]

const match = (name: string) => new RegExp(`^mcp__shark-overdrive__${name}$`)

async function runTool($: Engine, tool: Tool, e: Input) {
  const missing = tool.required.find(key => typeof e[key] !== 'string' || (e[key] as string).trim() === '')
  if (missing !== undefined) return { deny: `${tool.name} needs an ${missing}.` }
  const ran = await runTasks($, tool.args(e))
  if (tool.writes && ran.ok) void refreshBoardIfOpen($)
  return ran.ok ? { result: ran.text } : { deny: `${tool.name}: ${ran.text}` }
}

/** Registers the task tools with the engine at session start; a failed registration goes to the log. */
export async function startTasks($: Engine) {
  for (const tool of TOOLS) {
    try {
      await $.tool.register({ name: tool.name, description: tool.description, inputSchema: { type: 'object', properties: tool.properties, required: tool.required }, isDeferred: false })
    } catch (error) {
      $.ui.log(`shark-overdrive: ${tool.name} not registered: ${String(error)}`)
    }
  }
}

/** Hooks the calls of the task tools. */
export const registerTasks = (on: On) => {
  for (const tool of TOOLS) {
    on('tool.run', { tool: match(tool.name) }, ($, e) => runTool($, tool, e as Input)).catch(() => ({ deny: `${tool.name} failed; see the debug log. Run tasks.mjs by hand.` }))
  }
}
