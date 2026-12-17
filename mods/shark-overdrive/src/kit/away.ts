/** The calls of the mod to the kit's `away.mjs` (the kit owns the away state, the hard-deny rules and the log). Each call names this session. */
import { sharkDataDir } from './locate'
import type { AwayContext, AwayLogEntry, AwayStatus } from '../../types'
import type { EngineInterface as Engine } from 'claude-code'

const SCRIPT = 'skills/operator/scripts/away.mjs'
const KIT_MS = 10_000

type Ran = { exitCode: number; stdout: string; stderr: string }

async function run($: Engine, args: string[], stdin?: string): Promise<Ran | null> {
  const kit = await sharkDataDir($)
  if (kit === null) return null
  const session = await $.session.id()
  const ran = await $.process.run(['node', `${kit.root}/${SCRIPT}`, ...args, '--session', session], { cwd: await $.session.root(), timeoutMs: KIT_MS, ...(stdin === undefined ? {} : { stdin }) })
  if (ran.exitCode !== 0) $.ui.log(`shark-overdrive: away ${args[0]} exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`, { to: 'debug' })
  return ran
}

/** Gives the away state, or null when the kit does not answer: a caller reads null as off. */
export async function awayStatus($: Engine): Promise<AwayStatus | null> {
  try {
    const ran = await run($, ['status', '--json'])
    return ran?.exitCode === 0 ? (JSON.parse(ran.stdout) as AwayStatus) : null
  } catch (error) {
    $.ui.log(`shark-overdrive: away status not read: ${String(error)}`, { to: 'debug' })
    return null
  }
}

/** The standby of this session: whether it is on, and its start as an ISO time. */
export type Presence = { standby: boolean; standbySince: string }

/** The period of the owner DM thread: its start, and `standby` for a standby period. */
export type PresencePeriod = { since: string; period?: 'standby' }

/**
 * Gives the period of this session: the standby period while standby, else the away period.
 *
 * @param presence - The standby of this session.
 * @returns The period, or null when the session is neither standby nor away.
 */
export async function presencePeriod($: Engine, presence: Presence): Promise<PresencePeriod | null> {
  if (presence.standby) return presence.standbySince === '' ? null : { since: presence.standbySince, period: 'standby' }
  const since = (await awayStatus($))?.since
  return since === undefined || since === '' ? null : { since }
}

/** Gives what the judge reads about the work. A kit that does not answer gives an empty context. */
export async function awayContext($: Engine): Promise<AwayContext> {
  const empty: AwayContext = { ownerRules: '', invariants: '', places: [] }
  try {
    const ran = await run($, ['context', '--json'])
    return ran?.exitCode === 0 ? { ...empty, ...(JSON.parse(ran.stdout) as Partial<AwayContext>) } : empty
  } catch (error) {
    $.ui.log(`shark-overdrive: away context not read: ${String(error)}`, { to: 'debug' })
    return empty
  }
}

/** Appends one verdict to the away log through the kit. */
export async function awayLog($: Engine, entry: AwayLogEntry): Promise<void> {
  try {
    await run($, ['log'], JSON.stringify(entry))
  } catch (error) {
    $.ui.log(`shark-overdrive: away log not written: ${String(error)}`, { to: 'debug' })
  }
}

/** Runs `away.mjs <args>` for the command and gives its stdout; gives null when the kit is missing or refuses. */
export async function awayRun($: Engine, args: string[]): Promise<string | null> {
  try {
    const ran = await run($, args)
    return ran?.exitCode === 0 ? ran.stdout.trim() : null
  } catch (error) {
    $.ui.log(`shark-overdrive: away ${args[0]} failed: ${String(error)}`, { to: 'debug' })
    return null
  }
}

/** One call in the away report: when, the tool, its input text and the reason of the verdict. */
export type AwayCall = { at: string; tool: string; input: string; reason: string }

/** The report of `away.mjs off --json`: the period, the counts, the queued and escalated calls, and the Markdown digest. */
export type AwayReport = { since?: string; endedAt: string; counts: Record<string, number>; queued: AwayCall[]; escalated: AwayCall[]; digest: string }

let lastReport: AwayReport | null = null

const reportOf = (out: string): AwayReport | null => {
  try {
    const value = JSON.parse(out) as Partial<AwayReport>
    return typeof value.digest === 'string' && Array.isArray(value.queued) && Array.isArray(value.escalated) ? (value as AwayReport) : null
  } catch {
    return null
  }
}

/**
 * Turns away mode off and gives the digest text. A kit with `off --json` also leaves its report for `takeAwayReport`.
 *
 * @returns The Markdown digest, or null when the kit failed.
 * @example const digest = await awayOff($) // '# Away mode: …'
 */
export async function awayOff($: Engine): Promise<string | null> {
  const out = await awayRun($, ['off', '--json'])
  lastReport = out === null ? null : reportOf(out)
  return out === null ? null : (lastReport?.digest.trim() ?? out)
}

/**
 * Gives the report of the last `awayOff` one time, then forgets it.
 *
 * @returns The report, or null when the kit gave only the digest text.
 */
export function takeAwayReport(): AwayReport | null {
  const report = lastReport
  lastReport = null
  return report
}
