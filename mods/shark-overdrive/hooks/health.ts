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

let scriptPath: string | null | undefined // undefined: not looked for yet
let running = false

// shark's SessionStart hook writes its plugin root into its data folder
// (`<config>/plugins/data/<shark…>/plugin-root`). The first folder whose root
// holds the code-health script is the one.
// Also used by grades.ts: one lookup per module load.
export async function findHealthScript($: Engine): Promise<string | null> {
  if (scriptPath === undefined) scriptPath = await findScript($)
  return scriptPath
}

/** shark's data folder (the shark tool folder) and plugin root, from its `plugin-root` record. */
export async function sharkDataDir($: Engine): Promise<{ data: string; root: string } | null> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
    const dataDir = `${config}/plugins/data`
    for (const entry of await $.fs.list(dataDir)) {
      if (!entry.name.startsWith('shark') || entry.name.startsWith('shark-overdrive')) continue
      const record = `${dataDir}/${entry.name}/plugin-root`
      if (!(await $.fs.exists(record))) continue
      const root = (await $.fs.read(record)).trim()
      if (root !== '' && (await $.fs.exists(`${root}/${SCRIPT}`))) return { data: `${dataDir}/${entry.name}`, root }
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
// the porcelain text it reviews; with `onlyIfChanged`, an unchanged tree is skipped.
export async function runHealth($: Engine, tree: string, onlyIfChanged: boolean) {
  if (running) return
  const last = await read($, healthState)
  if (onlyIfChanged && last.status !== 'unknown' && last.tree === tree) return
  running = true
  try {
    if (scriptPath === undefined) scriptPath = await findScript($)
    if (scriptPath === null) {
      await update($, healthState, () => ({ ...EMPTY_HEALTH, status: 'no-shark' as const, at: Date.now(), tree }))
      return
    }
    await update($, healthState, prev => ({ ...prev, status: 'running' as const }))
    const root = await $.session.root()
    const ran = await $.process.run(['node', scriptPath, 'diff', '--json'], { cwd: root, timeoutMs: 60_000 })
    await update($, healthState, () => healthFrom(ran.exitCode, ran.stdout, tree, Date.now()))
  } catch (error) {
    await update($, healthState, () => ({ ...EMPTY_HEALTH, status: 'not-verified' as const, notVerified: [String(error)], at: Date.now(), tree }))
  } finally {
    running = false
  }
}
