import { kitPaths } from './paths'
import type { Question } from '../../types'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

/** Reads the open entries of `.shark/decisions.jsonl` with the kit's `decisions.mjs questions --json` (owner decision 2026-11-29). */
export async function questionsFromStore($: Engine): Promise<Question[]> {
  try {
    const paths = await kitPaths($)
    if (paths === null) return []
    const ran = await $.process.run(['node', paths.decisionsScript, 'questions', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    if (ran.exitCode !== 0) $.ui.log(`shark-overdrive: decisions questions exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`, { to: 'debug' })
    return ran.exitCode === 0 ? (JSON.parse(ran.stdout) as Question[]) : []
  } catch (error) {
    $.ui.log(`shark-overdrive: decisions not read: ${String(error)}`, { to: 'debug' })
    return []
  }
}
