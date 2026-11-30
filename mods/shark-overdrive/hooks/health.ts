import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Health, HealthFinding, ProjectInfo } from '../types'

// The Health block's data: shark:code-health's own review (`health.mjs diff
// --json`), run against the working tree. One rule, one place: the mod never
// runs an analyzer itself; it asks the kit's script and draws the answer.

type Engine = EngineInterface

export const EMPTY_HEALTH: Health = { status: 'unknown', findings: [], notVerified: [], files: 0, at: null, tree: '' }
export const healthState = atom({ plugin: 'shark-overdrive', key: 'health' } as const, EMPTY_HEALTH, { shape: 'health-1' })

const SCRIPT = 'skills/code-health/scripts/health.mjs'
const EXIT_MISSING_ROWS = 3
export const REVIEW_TIMEOUT_MS = 300_000

let scriptPath: string | null | undefined // undefined: not looked for yet
let running = false

// shark's SessionStart hook writes its plugin root into its data folder
// (`<config>/plugins/data/<shark…>/plugin-root`, the last root, and one file
// for each root in `plugin-roots/`). The first root that still holds the
// code-health script is the one, so a kit copy that is gone does not hide it.
// Also used by grades.ts: one lookup per module load.
export async function findHealthScript($: Engine): Promise<string | null> {
  if (scriptPath === undefined) scriptPath = await findScript($)
  return scriptPath
}

/** The root records of a data folder: the last root first, then one for each root. */
async function recordsIn($: Engine, data: string): Promise<string[]> {
  const records: string[] = []
  if (await $.fs.exists(`${data}/plugin-root`)) records.push(`${data}/plugin-root`)
  if (await $.fs.exists(`${data}/plugin-roots`)) {
    for (const entry of await $.fs.list(`${data}/plugin-roots`)) records.push(`${data}/plugin-roots/${entry.name}`)
  }
  return records
}

/** shark's data folder (the shark tool folder) and plugin root, from its `plugin-root` record. */
export async function sharkDataDir($: Engine): Promise<{ data: string; root: string } | null> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
    const dataDir = `${config}/plugins/data`
    for (const entry of await $.fs.list(dataDir)) {
      if (!entry.name.startsWith('shark') || entry.name.startsWith('shark-overdrive')) continue
      const data = `${dataDir}/${entry.name}`
      for (const record of await recordsIn($, data)) {
        const root = (await $.fs.read(record)).trim()
        if (root !== '' && (await $.fs.exists(`${root}/${SCRIPT}`))) return { data, root }
      }
    }
  } catch (error) {
    $.ui.log(`shark-overdrive: shark data folder not found: ${String(error)}`, { to: 'debug' })
  }
  return null
}

async function findScript($: Engine): Promise<string | null> {
  const found = await sharkDataDir($)
  return found === null ? null : `${found.root}/${SCRIPT}`
}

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

// ---- Scope: what range the block reviews ------------------------------------
// `session` (the default) reviews what changed since the session started,
// committed or not: the range of the stop review (hooks/health-review.mjs).
// `live` reviews only the changes that are not committed.

export type Scope = 'session' | 'live'
export const nextScope = (s: Scope): Scope => (s === 'session' ? 'live' : 'session')
/** The footer's look of a range: its icon (an Icons key), its name and what it covers. */
export const scopeLook = (s: Scope) =>
  s === 'session' ? ({ icon: 'since', name: 'session', words: 'since the session start' } as const) : ({ icon: 'live', name: 'live', words: 'uncommitted only' } as const)
export const reviewHookOf = (healthScript: string) => healthScript.replace(/skills\/code-health\/scripts\/health\.mjs$/, 'hooks/health-review.mjs')

/**
 * The review command: with the session's base for `session`, else (live, or no recorded base) the working tree.
 * Without `run` it only asks what is stale; no analyzer runs.
 */
export const reviewArgv = (script: string, scope: Scope, base: string | null, run: boolean) => [
  'node', script, 'review', '--json',
  ...(run ? [] : ['--status']),
  ...(scope === 'session' && base !== null ? ['--base', base] : []),
]

/** The commit the stop review uses as its base in this session (recorded at its start), or null. */
async function sessionBase($: Engine, script: string, root: string): Promise<string | null> {
  const input = JSON.stringify({ session_id: await $.session.id(), cwd: root })
  const ran = await $.process.run(['node', reviewHookOf(script), 'base'], { cwd: root, stdin: input, timeoutMs: 10_000 })
  const sha = ran.stdout.trim()
  return ran.exitCode === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null
}

/** The range the last review covered: the session only when it had the session's base. */
export const reviewedScope = (h: Health): Scope => ((h.scope ?? 'session') === 'session' && typeof h.base === 'string' ? 'session' : 'live')

/** The scope `v` picks: the one the block does not show now. */
export const switchedScope = (h: Health): Scope => nextScope(reviewedScope(h))

/** Switches the block between `session` and `live`, then asks again. */
export async function switchScope($: Engine, tree: string) {
  await update($, healthState, prev => ({ ...prev, scope: switchedScope(prev) }))
  await runHealth($, tree, false)
}

const statusOf = (h: { findings: HealthFinding[]; notVerified: string[]; stale: number }): Health['status'] => {
  if (h.findings.length > 0) return 'findings'
  if (h.notVerified.length > 0) return 'not-verified'
  return h.stale > 0 ? 'stale' : 'clean'
}

// What `health.mjs review --json` printed, as the block's state.
export const healthFrom = (exitCode: number, stdout: string, tree: string, at: number): Health => {
  let parsed: { code?: number; findings?: HealthFinding[]; notVerified?: string[]; files?: string[]; review?: { stale: string[] } } = {}
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return { ...EMPTY_HEALTH, status: 'not-verified', notVerified: [`no JSON from the review (exit ${exitCode})`], at, tree }
  }
  const findings = (parsed.findings ?? []).map(f => ({ ruleId: f.ruleId, level: f.level, file: f.file, line: f.line, message: f.message }))
  const notVerified = parsed.notVerified ?? []
  const files = parsed.files?.length ?? 0
  const stale = parsed.review?.stale.length ?? 0
  const base = { findings, notVerified, files, stale, at, tree }
  const code = parsed.code ?? exitCode
  if (code === EXIT_MISSING_ROWS) return { ...EMPTY_HEALTH, status: 'not-set-up', notVerified, at, tree }
  return { status: statusOf(base), ...base }
}

// Asks the kit what is stale, or with `run` (the rescan key) runs the review; a second call while one runs does
// nothing. `tree` is the porcelain text at the call.
export async function runHealth($: Engine, tree: string, run: boolean) {
  if (running) return
  const last = await read($, healthState)
  running = true
  try {
    if (scriptPath === undefined) scriptPath = await findScript($)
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
