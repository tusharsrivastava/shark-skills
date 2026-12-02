/** The kit's own answer to where its files and the git files of the work tree are (`health.mjs paths --json`). */
import { findHealthScript } from './locate'
import type { KitPaths } from '../../types'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

let cached: { root: string; paths: KitPaths } | undefined

/**
 * Gives the paths that the kit resolves, or null without the kit or when its answer has no `paths`.
 * The kit runs once for each session folder.
 */
export async function kitPaths($: Engine): Promise<KitPaths | null> {
  const root = await $.session.root()
  if (cached?.root === root) return cached.paths
  const script = await findHealthScript($)
  if (script === null) return null
  try {
    const ran = await $.process.run(['node', script, 'paths', '--json'], { cwd: root, timeoutMs: 10_000 })
    const paths = (JSON.parse(ran.stdout) as { paths?: KitPaths }).paths
    if (paths === undefined) return null
    cached = { root, paths }
    return paths
  } catch {
    return null
  }
}
