/**
 * Finds a Slack channel server that runs old code (D-20261215-c8f0). The engine starts `slack.mjs` one time for each session
 * and the plugin cannot start it again, so after an edit or a plugin update the server keeps the code of the session start.
 */
import { atom, read, update, type EngineInterface as Engine } from 'claude-code'
import type { SlackServer } from '../../types'

const BUILD_MS = 5000

/** The notice when the channel build of this copy differs from the build that the server started from. */
export const SERVER_OLD = 'shark-overdrive: the Slack channel server runs old code. Start a new Claude Code session to load the new code.'

const serverBuild = atom({ plugin: 'shark-overdrive', key: 'slack-server' } as const, { build: null } as SlackServer, { shape: 'slack-server-1' })

/** Gives the build of the `channel` folder of this copy of the plugin, or null when it cannot be read. A failure is logged. */
async function channelBuild($: Engine): Promise<string | null> {
  try {
    const root = (await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT
    if (root === undefined || root === '') throw new Error('CLAUDE_PLUGIN_ROOT is missing')
    const ran = await $.process.run(['node', `${root}/channel/code-watch.mjs`, 'build'], { timeoutMs: BUILD_MS })
    const build = ran.stdout.trim()
    if (ran.exitCode !== 0 || !/^[0-9a-f]{12}$/.test(build)) throw new Error(`exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`)
    return build
  } catch (error) {
    $.ui.log(`shark-overdrive: slack channel build not read: ${String(error)}`, { to: 'debug' })
    return null
  }
}

/** Keeps the channel build of the session start: the build that the channel server started from. */
export async function recordServerBuild($: Engine) {
  const build = await channelBuild($)
  await update($, serverBuild, () => ({ build }))
}

/** Shows SERVER_OLD when the channel build of this copy differs from the build of the session start. Without both builds, it shows nothing. */
export async function checkServerCode($: Engine) {
  const { build: started } = await read($, serverBuild)
  if (started === null) return
  const now = await channelBuild($)
  if (now === null || now === started) return
  $.ui.log(`shark-overdrive: slack channel server build ${started}, plugin build ${now}`, { to: 'debug' })
  $.ui.toast(SERVER_OLD)
}

const check = { isDone: false }

/** Lets the next checkServerCodeOnce run. The Slack feature calls it when a copy of the mod registers. */
export function resetServerCheck() {
  check.isDone = false
}

/** Runs checkServerCode one time for each copy of the mod: a reload makes a new copy. */
export async function checkServerCodeOnce($: Engine) {
  if (check.isDone) return
  check.isDone = true
  await checkServerCode($)
}
