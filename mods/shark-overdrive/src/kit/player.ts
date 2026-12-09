/** The mod's one way to the music player: `player.mjs` run as a process. The mod reads no player file but the art pixels. */
import type { EngineInterface as Engine } from 'claude-code'
import type { MusicStatus } from '../../types'
import type { PlayerAnswer } from '../model/music'
import { fromBase64 } from '../model/png'

export type { PlayerAnswer } from '../model/music'

const ENSURE_MS = 8000
const STATUS_MS = 3000
const SEND_MS = 3000
const WATCH_DOWN_CODE = 3
const ART_BYTES = 16 * 8 * 4

type Env = { root: string; pid: string; vars: Record<string, string> }
type Call = { label: string; args: (env: Env) => string[]; timeoutMs: number; quiet?: true }

const STATES = ['idle', 'playing', 'paused']
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const orNull = (value: unknown, check: (v: unknown) => boolean) => value === null || check(value)

const isNumber = (value: unknown) => typeof value === 'number'
const isBoolean = (value: unknown) => typeof value === 'boolean'
const isString = (value: unknown) => typeof value === 'string'
const isState = (value: unknown) => isString(value) && STATES.includes(value as string)
const isArt = (v: unknown) => isObject(v) && isString(v.png) && isString(v.rgba)
const isError = (v: unknown) => isObject(v) && isString(v.text)

/** The type check of each field of a status v1. */
const STATUS_FIELDS: Record<string, (value: unknown) => boolean> = {
  state: isState,
  sessions: isNumber,
  source: isObject,
  track: v => orNull(v, isObject),
  volume: isNumber,
  shuffle: isBoolean,
  credit: v => orNull(v, isObject),
  art: v => orNull(v, isArt),
  error: v => orNull(v, isError),
}

/** Tells whether `value` is a status v1: the version and the type of each field of the contract. */
function isStatus(value: unknown): value is MusicStatus {
  if (!isObject(value) || value.v !== 1) return false
  return Object.entries(STATUS_FIELDS).every(([field, check]) => check(value[field]))
}

function parseStatus(stdout: string): PlayerAnswer | string {
  try {
    const status: unknown = JSON.parse(stdout)
    return isStatus(status) ? { kind: 'status', status } : 'stdout is not a status v1'
  } catch {
    return 'stdout is not JSON'
  }
}

async function readEnv($: Engine): Promise<Env | string> {
  try {
    const vars = await $.process.hookEnv()
    const root = vars.CLAUDE_PLUGIN_ROOT
    const pid = vars.CLAUDE_PID
    if (root === undefined || root === '') return 'CLAUDE_PLUGIN_ROOT is missing'
    if (pid === undefined || pid === '') return 'CLAUDE_PID is missing'
    return { root, pid, vars }
  } catch (error) {
    return `no hook environment: ${String(error)}`
  }
}

/** Runs the player once and sorts its answer by exit code. A failure is logged once, unless the call is quiet. */
async function call($: Engine, c: Call): Promise<PlayerAnswer> {
  const failed = (reason: string): PlayerAnswer => {
    if (c.quiet !== true) $.ui.log(`shark-overdrive: music ${c.label} failed: ${reason}`)
    return { kind: 'failed' }
  }
  const env = await readEnv($)
  if (typeof env === 'string') return failed(env)
  try {
    const ran = await $.process.run(['node', `${env.root}/player/player.mjs`, ...c.args(env)], { env: env.vars, timeoutMs: c.timeoutMs })
    if (ran.exitCode === 3) return { kind: 'down' }
    if (ran.exitCode === 2) return { kind: 'bad-command' }
    if (ran.exitCode !== 0) return failed(`exit ${ran.exitCode}`)
    const parsed = parseStatus(ran.stdout)
    return typeof parsed === 'string' ? failed(parsed) : parsed
  } catch (error) {
    return failed(String(error))
  }
}

/** Starts the player when none runs and joins this session. Never rejects. */
export function playerEnsure($: Engine, settings: { playlist: string; cache: string }): Promise<PlayerAnswer> {
  return call($, { label: 'ensure', args: () => ['ensure', '--playlist', settings.playlist, '--cache', settings.cache], timeoutMs: ENSURE_MS })
}

/** Asks the player for its status. A failure is not logged, because the caller asks again. Never rejects. */
export function playerStatus($: Engine): Promise<PlayerAnswer> {
  return call($, { label: 'status', args: () => ['status', '--json'], timeoutMs: STATUS_MS, quiet: true })
}

/** Takes the complete lines out of `text` after the unfinished line `rest`, and gives the new unfinished line. */
function splitLines(rest: string, text: string): { lines: string[]; rest: string } {
  const parts = (rest + text).split('\n')
  return { lines: parts.slice(0, -1).filter(part => part !== ''), rest: parts[parts.length - 1] ?? '' }
}

/** The answer for the end of a watch child: exit 3 means that the daemon stopped. */
function watchEnd($: Engine, ended: { code: number | null; signal: string | null }): PlayerAnswer {
  if (ended.code === WATCH_DOWN_CODE) return { kind: 'down' }
  $.ui.log(`shark-overdrive: music watch ended: code ${String(ended.code)}, signal ${String(ended.signal)}`)
  return { kind: 'failed' }
}

/**
 * Follows the status that the player pushes: one answer for each status line of one `player.mjs watch` child.
 * The last answer is the end of the child: `down` when the daemon stopped, `failed` for any other end.
 * Stopping the loop kills the child. A line that is not a status v1 is logged and skipped. Never rejects.
 */
export async function* playerWatch($: Engine): AsyncGenerator<PlayerAnswer> {
  const env = await readEnv($)
  if (typeof env === 'string') {
    $.ui.log(`shark-overdrive: music watch failed: ${env}`)
    return yield { kind: 'failed' }
  }
  let rest = ''
  try {
    const child = $.process.spawn({ argv: ['node', `${env.root}/player/player.mjs`, 'watch'], env: env.vars })
    for await (const piece of child) {
      if (piece.stream !== 'stdout') continue
      const split = splitLines(rest, piece.text)
      rest = split.rest
      for (const text of split.lines) {
        const parsed = parseStatus(text)
        if (typeof parsed === 'string') $.ui.log(`shark-overdrive: music watch line skipped: ${parsed}`)
        else yield parsed
      }
    }
    yield watchEnd($, await child.result)
  } catch (error) {
    $.ui.log(`shark-overdrive: music watch failed: ${String(error)}`)
    yield { kind: 'failed' }
  }
}

/**
 * Sends one command to the player and gives the status after it. Never rejects.
 *
 * @param words - The command and its arguments. Example: `['volume', '50']`.
 * @param timeoutMs - The time that the player has to answer.
 */
export function playerSend($: Engine, words: readonly string[], timeoutMs = SEND_MS): Promise<PlayerAnswer> {
  return call($, { label: `send ${words[0] ?? ''}`, args: () => ['send', ...words], timeoutMs })
}

/** Tells the player that this Claude process leaves, within `timeoutMs`. Never rejects. */
export function playerLeave($: Engine, timeoutMs: number): Promise<PlayerAnswer> {
  return call($, { label: 'send leave', args: env => ['send', 'leave', env.pid], timeoutMs })
}

/** Starts the player when needed, then plays, in one process. The key `m` and `/shark-music play` use it. Never rejects. */
export function playerPlay($: Engine, settings: { playlist: string; cache: string }): Promise<PlayerAnswer> {
  return call($, { label: 'play', args: () => ['play', '--playlist', settings.playlist, '--cache', settings.cache], timeoutMs: ENSURE_MS + SEND_MS })
}

/**
 * Reads the 16 x 8 RGBA pixels of an album cover file.
 *
 * @param rgbaPath - The `art.rgba` path of the last status.
 * @returns The 512 bytes, or null when the file is unreadable or has another size.
 */
export async function playerArtPixels($: Engine, rgbaPath: string): Promise<Uint8Array | null> {
  try {
    const { base64 } = await $.fs.read(rgbaPath, { as: 'bytes', length: ART_BYTES + 1 })
    const bytes = fromBase64(base64)
    return bytes.length === ART_BYTES ? Uint8Array.from(bytes) : null
  } catch {
    return null
  }
}
