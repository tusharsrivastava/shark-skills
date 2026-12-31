import { sharkDataDir } from './locate'
import type { EngineInterface as Engine } from 'claude-code'

export const TASKS_SCRIPT = 'skills/handoff/scripts/tasks.mjs'

/**
 * Runs the kit's tasks.mjs, the one writer of the task store, in the session root.
 *
 * @param args - The arguments after the script, for example `['start', 'T-20261216-aaaa']`.
 * @returns `ok` with the output, or not `ok` with the kit message; not `ok` without the kit.
 * @example
 * await runTasks($, ['start', 'T-20261216-aaaa']) // { ok: true, text: 'T-20261216-aaaa' }
 */
export async function runTasks($: Engine, args: string[]): Promise<{ ok: boolean; text: string }> {
  const kit = await sharkDataDir($)
  if (kit === null) return { ok: false, text: 'the shark kit is not found; run tasks.mjs from the kit by hand' }
  const ran = await $.process.run(['node', `${kit.root}/${TASKS_SCRIPT}`, ...args], { cwd: await $.session.root(), timeoutMs: 10_000 })
  return ran.exitCode === 0 ? { ok: true, text: ran.stdout.trim() } : { ok: false, text: (ran.stderr || ran.stdout).trim() }
}
