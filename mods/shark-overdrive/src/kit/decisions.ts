import { sharkDataDir } from './locate'
import { storeQuestions } from '../model/board'
import type { Question } from '../../types'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface
const DECISIONS = 'skills/handoff/scripts/decisions.mjs'

/** Reads the open entries of `.shark/decisions.jsonl` with the kit's script (owner decision 2026-11-29). */
export async function questionsFromStore($: Engine): Promise<Question[]> {
  try {
    const kit = await sharkDataDir($)
    if (kit === null) return []
    const ran = await $.process.run(['node', `${kit.root}/${DECISIONS}`, 'list', '--open', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    if (ran.exitCode !== 0) $.ui.log(`shark-overdrive: decisions list exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`, { to: 'debug' })
    return ran.exitCode === 0 ? storeQuestions(ran.stdout) : []
  } catch (error) {
    $.ui.log(`shark-overdrive: decisions not read: ${String(error)}`, { to: 'debug' })
    return []
  }
}
