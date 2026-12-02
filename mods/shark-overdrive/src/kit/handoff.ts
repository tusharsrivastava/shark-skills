import { SCRIPT as HEALTH_SCRIPT, sharkDataDir } from './locate'
import { handoffOf } from '../model/board'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

export async function handoffFacts($: Engine) {
  try {
    const kit = await sharkDataDir($)
    if (kit === null) return null
    const ran = await $.process.run(['node', `${kit.root}/${HEALTH_SCRIPT}`, 'handoff', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return ran.exitCode === 0 ? handoffOf(ran.stdout) : null
  } catch {
    return null // No kit, or it failed: the handoff shows as none.
  }
}
