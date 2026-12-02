import { findHealthScript } from './locate'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

/** Reads the shark working rules that the spinner shows as tips (`health.mjs tips --json`), or none without the kit. */
export async function readTips($: Engine): Promise<string[]> {
  try {
    const script = await findHealthScript($)
    if (script === null) return []
    const ran = await $.process.run(['node', script, 'tips', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return (JSON.parse(ran.stdout) as { tips?: string[] }).tips ?? []
  } catch {
    return []
  }
}
