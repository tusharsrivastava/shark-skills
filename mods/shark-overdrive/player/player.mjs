// @ts-check
// CLI of the lofi player: ensure, play, watch, status, send, serve (contract sections 3.1 to 3.4).
// Env read: CLAUDE_PLUGIN_DATA, CLAUDE_PID, CLAUDE_CODE_SESSION_ID, PATH.
// Test-only env: SHARK_MUSIC_PRUNE_MS (default 15000), SHARK_MUSIC_LOFIJAZZ_BASE, SHARK_MUSIC_COVER_BASE, SHARK_MUSIC_BUILD.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentBuild } from './build.mjs'
import { askDaemon, DEFAULT_COVER_BASE, DEFAULT_LOFIJAZZ_BASE, parseCommand, startDaemon, watchDaemon } from './daemon.mjs'
import { musicDir, socketPath } from './paths.mjs'
import { openLog } from './state.mjs'

const SELF = fileURLToPath(import.meta.url)
const USAGE = 'usage: player.mjs ensure --playlist <value> --cache <off|50|100|200> | play --playlist <value> --cache <n> | watch | status --json | send <cmd> [args] | serve --playlist <value> --cache <n>'
const WAIT_MS = 3000
const POLL_MS = 100
const ASK_MS = 10_000

class UsageError extends Error {}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** @param {string[]} argv @param {string} name */
function flag(argv, name) {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}

/** @param {NodeJS.ProcessEnv} env */
function locate(env) {
  const dataDir = env.CLAUDE_PLUGIN_DATA
  if (!dataDir) throw new UsageError('CLAUDE_PLUGIN_DATA is not set')
  const platform = process.platform
  const uid = platform === 'win32' ? os.userInfo().username : os.userInfo().uid
  return { dataDir, music: musicDir(dataDir), socket: socketPath({ dataDir, uid, tmpdir: os.tmpdir(), platform }) }
}

/** @param {unknown} status */
function printStatus(status) {
  process.stdout.write(`${JSON.stringify(status)}\n`)
}

/** @param {string} socket @param {string} cmd @param {string[]} args @returns {Promise<number>} */
async function sendAndPrint(socket, cmd, args) {
  const reply = await askDaemon(socket, cmd, args, ASK_MS)
  if (reply.down) return 3
  if (!reply.ok) {
    if (reply.code === 'bad-command') process.stderr.write(`player: bad command. ${USAGE}\n`)
    return reply.code === 'bad-command' ? 2 : 1
  }
  printStatus(reply.status)
  return 0
}

/** @param {string} socket @param {() => boolean} [giveUp] */
async function waitForSocket(socket, giveUp = () => false) {
  const until = Date.now() + WAIT_MS
  while (Date.now() < until && !giveUp()) {
    if (!(await askDaemon(socket, 'status', [], 500)).down) return true
    await sleep(POLL_MS)
  }
  return false
}

/** @param {string} lock */
function lockHolderGone(lock) {
  try {
    const pid = Number.parseInt(fs.readFileSync(lock, 'utf8'), 10)
    if (!(pid > 0)) return false
    process.kill(pid, 0)
    return false
  } catch (/** @type {any} */ e) {
    return e?.code === 'ESRCH'
  }
}

/**
 * Removes the socket and the lock of a daemon that does not answer, or that is of another build.
 *
 * @param {string} lock - The path of `daemon.lock`.
 * @param {string} socket - The socket path.
 * @param {string} build - The build id of this launcher.
 * @returns {Promise<boolean>} false when a daemon of this build answers: nothing is removed and the caller joins it.
 */
export async function clearStale(lock, socket, build) {
  const probe = await askDaemon(socket, 'status', [], 500)
  if (!probe.down && probe.status?.build === build) return false
  fs.rmSync(socket, { force: true })
  fs.rmSync(lock, { force: true })
  return true
}

/** @param {string[]} serveArgs */
function spawnDaemon(serveArgs) {
  const child = spawn(process.execPath, [SELF, 'serve', ...serveArgs], { detached: true, stdio: 'ignore', env: process.env })
  child.on('error', () => {})
  child.unref()
}

/** @param {string} socket @param {string} lock @returns {Promise<boolean>} true when the socket is down and the lock is gone. */
async function gone(socket, lock) {
  return (await askDaemon(socket, 'status', [], 500)).down && !fs.existsSync(lock)
}

/** Stops a daemon of another build with `quit`. After WAIT_MS it removes the stale socket and lock, unless a daemon of this build answers. */
/**
 * Stops a daemon of another build and waits until it is gone. The daemon decides: `quit <build>` stops it only when its
 * build differs, so a late call cannot stop a new daemon of this build. A daemon from before builds answers
 * `bad-command`, and then a plain `quit` stops it.
 *
 * @param {string} socket - The control socket path.
 * @param {string} lock - The lock file path.
 * @param {string} build - The build of this CLI.
 * @returns {Promise<void>} Resolves when the old daemon is gone, or when a daemon of this build answers.
 */
export async function retire(socket, lock, build) {
  const answer = await askDaemon(socket, 'quit', [build], ASK_MS)
  if (!answer.down && answer.ok === false && answer.code === 'bad-command') await askDaemon(socket, 'quit', [], ASK_MS)
  else if (!answer.down && answer.status?.build === build) return
  const until = Date.now() + WAIT_MS
  while (Date.now() < until && !(await gone(socket, lock))) await sleep(POLL_MS)
  if (!(await gone(socket, lock))) await clearStale(lock, socket, build)
}

/** @returns {Promise<boolean>} true when a daemon of this build answers after the lock protocol of section 3.4. */
async function startOrFind({ music, socket }, serveArgs, build) {
  const lock = path.join(music, 'daemon.lock')
  fs.mkdirSync(music, { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    const probe = await askDaemon(socket, 'status', [], 500)
    if (!probe.down && probe.status?.build === build) return true
    if (!probe.down) await retire(socket, lock, build)
    let spawned = false
    try {
      fs.closeSync(fs.openSync(lock, 'wx'))
      spawnDaemon(serveArgs)
      spawned = true
    } catch (/** @type {any} */ e) {
      if (e?.code !== 'EEXIST') throw e
    }
    if (await waitForSocket(socket, spawned ? undefined : () => lockHolderGone(lock))) return true
    if (!(await clearStale(lock, socket, build))) return true
  }
  return false
}

/** @param {string[]} argv @returns {{ playlist: string, cache: string }} */
function ensureFlags(argv) {
  const playlist = flag(argv, '--playlist')
  const cache = flag(argv, '--cache')
  const valid = playlist && parseCommand(['playlist', playlist]) && cache && parseCommand(['cache', cache])
  if (!valid) throw new UsageError('ensure needs --playlist <value> and --cache <off|50|100|200>')
  return { playlist, cache }
}

/**
 * Starts the daemon when it is down, joins it, and sends the playlist and the cache setting.
 *
 * @param {string[]} argv @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ socket: string, cache: string } | null>} The socket and the cache setting, or null when no daemon answers.
 */
async function prepare(argv, env) {
  const { playlist, cache } = ensureFlags(argv)
  const pid = env.CLAUDE_PID ?? ''
  const join = parseCommand(['join', pid, env.CLAUDE_CODE_SESSION_ID || 'unknown'])
  if (!join) throw new UsageError('CLAUDE_PID is not a positive integer')
  const where = locate(env)
  if (!(await startOrFind(where, ['--playlist', playlist, '--cache', cache], currentBuild(env)))) return null
  const joined = await askDaemon(where.socket, join.cmd, join.args, ASK_MS)
  if (joined.down) return null
  const setting = await askDaemon(where.socket, 'default-playlist', [playlist], ASK_MS)
  return setting.down ? null : { socket: where.socket, cache }
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env @returns {Promise<number>} */
async function ensure(argv, env) {
  const ready = await prepare(argv, env)
  return ready ? sendAndPrint(ready.socket, 'cache', [ready.cache]) : 3
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env @returns {Promise<number>} */
async function play(argv, env) {
  const ready = await prepare(argv, env)
  if (!ready) return 3
  const cached = await askDaemon(ready.socket, 'cache', [ready.cache], ASK_MS)
  return cached.down ? 3 : sendAndPrint(ready.socket, 'play', [])
}

/** @param {string} line @returns {boolean} true when the line is a status v1. */
function isStatusLine(line) {
  try {
    const parsed = JSON.parse(line)
    return parsed?.v === 1 && typeof parsed.state === 'string'
  } catch {
    return false
  }
}

/** @param {NodeJS.ProcessEnv} env @returns {Promise<number>} 2 when the first reply is not a status (an older daemon), else 3: the connection ends only when the daemon stops or is not there. */
async function watch(env) {
  let head = ''
  let verdict = /** @type {'wait' | 'status' | 'refused'} */ ('wait')
  await watchDaemon(locate(env).socket, (text) => {
    if (verdict === 'status') return void process.stdout.write(text)
    if (verdict === 'refused') return
    head += text
    const end = head.indexOf('\n')
    if (end < 0) return
    verdict = isStatusLine(head.slice(0, end)) ? 'status' : 'refused'
    if (verdict === 'status') process.stdout.write(head)
  })
  return verdict === 'refused' ? 2 : 3
}

/** @returns {string} */
function userAgent() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(SELF), '..', '.claude-plugin', 'plugin.json'), 'utf8'))
    return `shark-overdrive-music/${manifest.version}`
  } catch {
    return 'shark-overdrive-music/unknown'
  }
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env @returns {Promise<number>} */
async function serve(argv, env) {
  const playlist = flag(argv, '--playlist')
  const cache = flag(argv, '--cache')
  if (!playlist || !cache) throw new UsageError('serve needs --playlist and --cache')
  const where = locate(env)
  const [backend, cacheModule, art] = await Promise.all([import('./backend.mjs'), import('./cache.mjs'), import('./art.mjs')])
  const pruneMs = Number(env.SHARK_MUSIC_PRUNE_MS) > 0 ? Number(env.SHARK_MUSIC_PRUNE_MS) : 15_000
  const daemon = await startDaemon({
    dataDir: where.dataDir,
    socketPath: where.socket,
    playlist,
    cache,
    pruneMs,
    userAgent: userAgent(),
    build: currentBuild(env),
    lofijazzBase: env.SHARK_MUSIC_LOFIJAZZ_BASE || DEFAULT_LOFIJAZZ_BASE,
    coverBase: env.SHARK_MUSIC_COVER_BASE || DEFAULT_COVER_BASE,
    deps: { detect: backend.detect, startTrack: backend.startTrack, createCache: cacheModule.createCache, artFor: art.artFor, fetchImpl: fetch },
  })
  for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT'])) process.on(signal, () => void daemon.close())
  await daemon.closed
  return 0
}

/**
 * Runs one CLI verb.
 *
 * @param {string[]} argv - The arguments after `player.mjs`.
 * @param {NodeJS.ProcessEnv} env - The environment of the process.
 * @returns {Promise<number>} The exit code: 0 ok, 1 failure, 2 usage error, 3 no daemon answers.
 */
export async function run(argv, env) {
  const [verb, ...rest] = argv
  if (verb === 'ensure') return ensure(rest, env)
  if (verb === 'play') return play(rest, env)
  if (verb === 'watch') return watch(env)
  if (verb === 'serve') return serve(rest, env)
  if (verb === 'status') {
    if (!rest.includes('--json')) throw new UsageError('status needs --json')
    return sendAndPrint(locate(env).socket, 'status', [])
  }
  if (verb === 'send') {
    const cmd = parseCommand(rest)
    if (!cmd) throw new UsageError(`bad command: ${rest.join(' ')}`)
    return sendAndPrint(locate(env).socket, cmd.cmd, cmd.args)
  }
  throw new UsageError(`unknown verb: ${verb ?? '(none)'}`)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) {
  run(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code
      if (process.argv[2] === 'serve') process.exit(code)
    },
    (/** @type {any} */ e) => {
      if (e instanceof UsageError) {
        process.stderr.write(`player: ${e.message}. ${USAGE}\n`)
        process.exitCode = 2
        return
      }
      const detail = e?.message ?? String(e)
      if (process.argv[2] === 'serve' && process.env.CLAUDE_PLUGIN_DATA) openLog(musicDir(process.env.CLAUDE_PLUGIN_DATA))('serve-failed', detail)
      process.stderr.write(`player: ${detail}\n`)
      process.exitCode = 1
    },
  )
}
