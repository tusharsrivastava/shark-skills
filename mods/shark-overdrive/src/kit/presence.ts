/** Reads what the presence row shows: the away status from the kit and the thread counts from the Slack store. */
import { awayStatus } from './away'
import { slackHome } from './slack'
import { countThreads, type ThreadCounts } from '../model/presence'
import type { AwayStatus } from '../../types'
import type { EngineInterface as Engine } from 'claude-code'

const READ_MS = 10_000

/** The slash command that sets the presence of a session. */
export const PRESENCE_COMMAND = 'shark-presence'

export type PresenceRead = { away: AwayStatus | null; threads: ThreadCounts | null }

/** Reads the requests of this repository with `threads.mjs list --json`. A failed read is logged once and gives null. */
async function readThreads($: Engine): Promise<ThreadCounts | null> {
  try {
    const root = (await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT
    if (root === undefined || root === '') throw new Error('CLAUDE_PLUGIN_ROOT is missing')
    const store = `${await slackHome($)}/threads.jsonl`
    const ran = await $.process.run(['node', `${root}/channel/threads.mjs`, 'list', '--json', '--store', store], { timeoutMs: READ_MS })
    if (ran.exitCode !== 0) throw new Error(`exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`)
    return countThreads(JSON.parse(ran.stdout) as { repo?: string; state?: string }[], await $.session.root())
  } catch (error) {
    $.ui.log(`shark-overdrive: presence threads not read: ${String(error)}`, { to: 'debug' })
    return null
  }
}

/**
 * Reads the away status and, when `isStandby` is true, the thread counts. A failed read gives null.
 *
 * @param isStandby - True when this session is standby; the store is read only then.
 */
export async function readPresence($: Engine, isStandby: boolean): Promise<PresenceRead> {
  const [away, threads] = await Promise.all([awayStatus($), isStandby ? readThreads($) : Promise.resolve(null)])
  return { away, threads }
}
