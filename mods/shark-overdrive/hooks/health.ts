import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Health, HealthFinding, ProjectInfo } from '../types'
import { findHealthScript } from '../src/kit/locate'
import { EMPTY_HEALTH, REVIEW_TIMEOUT_MS, healthFrom, reviewArgv, reviewHookOf, switchedScope } from '../src/model/health'

// The Health block's data: shark:code-health's own review (`health.mjs diff
// --json`), run against the working tree. One rule, one place: the mod never
// runs an analyzer itself; it asks the kit's script and draws the answer.

type Engine = EngineInterface

export const healthState = atom({ plugin: 'shark-overdrive', key: 'health' } as const, EMPTY_HEALTH, { shape: 'health-1' })


let running = false


/** The commit the stop review uses as its base in this session (recorded at its start), or null. */
async function sessionBase($: Engine, script: string, root: string): Promise<string | null> {
  const input = JSON.stringify({ session_id: await $.session.id(), cwd: root })
  const ran = await $.process.run(['node', reviewHookOf(script), 'base'], { cwd: root, stdin: input, timeoutMs: 10_000 })
  const sha = ran.stdout.trim()
  return ran.exitCode === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null
}


/** Switches the block between `session` and `live`, then asks again. */
export async function switchScope($: Engine, tree: string) {
  await update($, healthState, prev => ({ ...prev, scope: switchedScope(prev) }))
  await runHealth($, tree, false)
}


// Asks the kit what is stale, or with `run` (the rescan key) runs the review; a second call while one runs does
// nothing. `tree` is the porcelain text at the call.
export async function runHealth($: Engine, tree: string, run: boolean) {
  if (running) return
  const last = await read($, healthState)
  running = true
  try {
    const scriptPath = await findHealthScript($)
    if (scriptPath === null) {
      await update($, healthState, prev => ({ ...EMPTY_HEALTH, status: 'no-shark' as const, at: Date.now(), tree, scope: prev.scope }))
      return
    }
    if (run) await update($, healthState, prev => ({ ...prev, status: 'running' as const }))
    const root = await $.session.root()
    const scope = last.scope ?? 'session'
    const base = scope === 'session' ? await sessionBase($, scriptPath, root) : null
    // The first review of a session analyzes every changed file (minutes on a long session); the kit caches each
    // file's result by content, so later reviews take seconds. Not awaited by the panel.
    const ran = await $.process.run(reviewArgv(scriptPath, scope, base, run), { cwd: root, timeoutMs: REVIEW_TIMEOUT_MS })
    await update($, healthState, () => ({ ...healthFrom(ran.exitCode, ran.stdout, tree, Date.now()), scope, base }))
  } catch (error) {
    await update($, healthState, prev => ({ ...EMPTY_HEALTH, status: 'not-verified' as const, notVerified: [String(error)], at: Date.now(), tree, scope: prev.scope }))
  } finally {
    running = false
  }
}
