import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Health, HealthFinding } from '../types'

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

/** The review command: with the session's base for `session`, else (live, or no recorded base) the working tree. */
export const diffArgv = (script: string, scope: Scope, base: string | null) =>
  scope === 'session' && base !== null ? ['node', script, 'diff', '--json', '--base', base] : ['node', script, 'diff', '--json']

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

/**
 * Whether the kept review still answers for `tree`: the same tree, and a review made since the scope change (it has
 * a `base`, a commit or null). A review kept from before has none and runs again.
 */
export const isCurrent = (h: Health, tree: string) => h.status !== 'unknown' && h.tree === tree && h.base !== undefined

/** Switches the block between `session` and `live`, then reviews again. */
export async function switchScope($: Engine, tree: string) {
  await update($, healthState, prev => ({ ...prev, scope: switchedScope(prev) }))
  await runHealth($, tree, false)
}

// What `health.mjs diff --json` printed, as the block's state.
export const healthFrom = (exitCode: number, stdout: string, tree: string, at: number): Health => {
  let parsed: { code?: number; findings?: HealthFinding[]; notVerified?: string[]; files?: string[] } = {}
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return { ...EMPTY_HEALTH, status: 'not-verified', notVerified: [`no JSON from the review (exit ${exitCode})`], at, tree }
  }
  const findings = (parsed.findings ?? []).map(f => ({ ruleId: f.ruleId, level: f.level, file: f.file, line: f.line, message: f.message }))
  const notVerified = parsed.notVerified ?? []
  const files = parsed.files?.length ?? 0
  const code = parsed.code ?? exitCode
  if (code === EXIT_MISSING_ROWS) return { ...EMPTY_HEALTH, status: 'not-set-up', notVerified, at, tree }
  if (findings.length > 0) return { status: 'findings', findings, notVerified, files, at, tree }
  if (notVerified.length > 0) return { status: 'not-verified', findings, notVerified, files, at, tree }
  return { status: 'clean', findings, notVerified, files, at, tree }
}

// Runs the review once; a second call while one runs does nothing. `tree` is
// the porcelain text it reviews; with `onlyIfChanged`, a current review is kept (isCurrent).
export async function runHealth($: Engine, tree: string, onlyIfChanged: boolean) {
  if (running) return
  const last = await read($, healthState)
  if (onlyIfChanged && isCurrent(last, tree)) return
  running = true
  try {
    if (scriptPath === undefined) scriptPath = await findScript($)
    if (scriptPath === null) {
      await update($, healthState, prev => ({ ...EMPTY_HEALTH, status: 'no-shark' as const, at: Date.now(), tree, scope: prev.scope }))
      return
    }
    await update($, healthState, prev => ({ ...prev, status: 'running' as const }))
    const root = await $.session.root()
    const scope = last.scope ?? 'session'
    const base = scope === 'session' ? await sessionBase($, scriptPath, root) : null
    // The first review of a session analyzes every changed file (minutes on a long session); the kit caches each
    // file's result by content, so later reviews take seconds. Not awaited by the panel.
    const ran = await $.process.run(diffArgv(scriptPath, scope, base), { cwd: root, timeoutMs: REVIEW_TIMEOUT_MS })
    await update($, healthState, () => ({ ...healthFrom(ran.exitCode, ran.stdout, tree, Date.now()), scope, base }))
  } catch (error) {
    await update($, healthState, prev => ({ ...EMPTY_HEALTH, status: 'not-verified' as const, notVerified: [String(error)], at: Date.now(), tree, scope: prev.scope }))
  } finally {
    running = false
  }
}
