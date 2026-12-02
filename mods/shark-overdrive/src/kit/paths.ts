/** The kit's own answer to where its files and the git files of the work tree are (`health.mjs paths --json`). */
import { findHealthScript } from './locate'
import type { KitPaths } from '../../types'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

const KIT_USAGE_EXIT = 2

let cached: { root: string; paths: KitPaths } | undefined

/**
 * Gives the paths that the kit resolves. The kit runs once for each session folder.
 *
 * @returns null without the kit, or when the kit refuses the command (usage exit, or an answer without `paths`).
 * @throws when the kit does not answer: a timeout, a start failure, or output that is not JSON.
 * @example const paths = await kitPaths($)
 */
export async function kitPaths($: Engine): Promise<KitPaths | null> {
  const root = await $.session.root()
  if (cached?.root === root) return cached.paths
  const script = await findHealthScript($)
  if (script === null) return null
  const ran = await $.process.run(['node', script, 'paths', '--json'], { cwd: root, timeoutMs: 10_000 })
  if (ran.exitCode === KIT_USAGE_EXIT) return null
  let answer: { paths?: unknown }
  try {
    answer = JSON.parse(ran.stdout) as { paths?: unknown }
  } catch {
    throw new Error(`health.mjs paths exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`)
  }
  if (typeof answer?.paths !== 'object' || answer.paths === null) return null
  const paths = answer.paths as KitPaths
  cached = { root, paths }
  return paths
}
