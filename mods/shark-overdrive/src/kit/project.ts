import { findHealthScript } from './locate'
import type { ProjectInfo } from '../../types'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface
/** The project file's facts as the kit reads them (`health.mjs project --json`), or null without the kit. */
export async function askProject($: Engine): Promise<ProjectInfo | null> {
  const script = await findHealthScript($)
  if (script === null) return null
  try {
    const ran = await $.process.run(['node', script, 'project', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return (JSON.parse(ran.stdout) as { info?: ProjectInfo }).info ?? null
  } catch {
    return null
  }
}
