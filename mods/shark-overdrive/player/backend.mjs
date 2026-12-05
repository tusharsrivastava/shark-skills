// @ts-check
import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { LEAD_SEC, SILENCE_LEAD_SEC, allowedBytes, scaleSamples } from './pcm.mjs'

/** @typedef {{ ffmpeg: string, ffplay: string }} Bins  absolute paths of the two programs */
/** @typedef {{ kind: 'ended' } | { kind: 'failed', child: 'ffmpeg' | 'ffplay', code: number | null, signal: string | null }} TrackEnd */

const TICK_MS = 20
const READ_AHEAD_BYTES = 176_400
const TERM_GRACE_MS = 1000
const STOP_CAP_MS = 1500
const LONG_PAUSE_MS = 30_000
const PLAY_ARGS = ['-v', 'error', '-nodisp', '-autoexit', '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0', '-f', 's16le', '-ar', '44100', '-ch_layout', 'stereo', '-i', 'pipe:0']

/**
 * Finds `ffmpeg` and `ffplay` on a PATH value, with no shell.
 * @param {string} pathValue  the PATH variable of the daemon
 * @param {string} platform   process.platform
 * @returns {{ bins: Bins } | { missing: Array<'ffmpeg' | 'ffplay'> }}   missing lists ffmpeg first when both are absent
 */
export function detect(pathValue, platform) {
  const dirs = pathValue.split(delimiter).filter(Boolean)
  const names = (/** @type {string} */ tool) => (platform === 'win32' ? [tool, `${tool}.exe`] : [tool])
  const find = (/** @type {string} */ tool) => {
    for (const dir of dirs) {
      for (const name of names(tool)) {
        const candidate = join(dir, name)
        try {
          accessSync(candidate, constants.X_OK)
          return candidate
        } catch {
          continue
        }
      }
    }
    return null
  }
  const ffmpeg = find('ffmpeg')
  const ffplay = find('ffplay')
  if (ffmpeg && ffplay) return { bins: { ffmpeg, ffplay } }
  /** @type {Array<'ffmpeg' | 'ffplay'>} */
  const missing = []
  if (!ffmpeg) missing.push('ffmpeg')
  if (!ffplay) missing.push('ffplay')
  return { missing }
}

/**
 * @typedef {object} Proc
 * @property {import('node:child_process').ChildProcess} child
 * @property {Promise<{ code: number | null, signal: string | null }>} exit  settles once at the exit event, also for a spawn error
 * @property {boolean} gone
 * @property {boolean} intentional  true when the track killed it on purpose
 */

/** Starts one child. A spawn error (ENOENT, EACCES) settles `exit` with code null. */
function launch(/** @type {string} */ file, /** @type {string[]} */ args, /** @type {import('node:child_process').StdioOptions} */ stdio) {
  const child = spawn(file, args, { stdio })
  /** @type {Proc} */
  const proc = { child, gone: false, intentional: false, exit: /** @type {any} */ (null) }
  proc.exit = new Promise((resolve) => {
    const settle = (/** @type {number | null} */ code, /** @type {string | null} */ signal) => {
      if (proc.gone) return
      proc.gone = true
      resolve({ code, signal })
    }
    child.once('error', () => child.pid === undefined && settle(null, null))
    child.once('exit', settle)
  })
  child.stdin?.on('error', () => {})
  child.stdout?.on('error', () => {})
  return proc
}

/** SIGTERM, then SIGKILL after 1000 ms. Resolves when the child exited, or after 1500 ms. */
function terminate(/** @type {Proc} */ proc) {
  if (proc.gone) return Promise.resolve()
  proc.child.kill('SIGTERM')
  const killer = setTimeout(() => proc.child.kill('SIGKILL'), TERM_GRACE_MS)
  const cap = new Promise((resolve) => setTimeout(resolve, STOP_CAP_MS).unref())
  return Promise.race([proc.exit, cap]).then(() => {
    clearTimeout(killer)
    proc.child.stdout?.destroy()
  })
}

/**
 * Starts ffmpeg and ffplay for one entry and paces the PCM between them. The audio clock starts at the first write. A pause feeds silence to ffplay.
 * @param {{ bins: Bins, source: string, isLive: boolean, volume: number, onEnd: (end: TrackEnd) => void, now?: () => number }} opts
 *   source: an http(s) URL or an absolute file path; volume: integer 0..100; now: monotonic ms
 * @returns {TrackHandle}
 */
export function startTrack({ bins, source, isLive, volume, onEnd, now = () => performance.now() }) {
  let currentVolume = volume
  let paused = false
  let pausedAtMs = 0
  let stopped = false
  let finished = false
  let started = false
  let clockBaseMs = 0
  let clockSinceMs = 0
  let outputSinceMs = 0
  let written = 0
  let queued = 0
  /** @type {Buffer[]} */
  let queue = []
  let decoderDone = false
  let stdinClosed = false
  /** @type {Promise<void>[]} */
  const retired = []
  /** @type {Promise<void> | null} */
  let stopPromise = null

  /** @type {Proc} */
  let player = startPlayer()
  /** @type {Proc} */
  let decoder = startDecoder()
  const timer = setInterval(pump, TICK_MS)

  function startPlayer() {
    const proc = launch(bins.ffplay, PLAY_ARGS, ['pipe', 'ignore', 'ignore'])
    proc.exit.then(({ code, signal }) => {
      if (player !== proc || proc.intentional) return
      if (code === 0 && stdinClosed) conclude({ kind: 'ended' })
      else conclude({ kind: 'failed', child: 'ffplay', code, signal })
    })
    return proc
  }

  function startDecoder(seekSec = 0) {
    const seek = seekSec > 0 ? ['-ss', seekSec.toFixed(3)] : []
    const proc = launch(bins.ffmpeg, ['-v', 'error', ...seek, '-i', source, '-f', 's16le', '-ar', '44100', '-ac', '2', '-'], ['ignore', 'pipe', 'ignore'])
    proc.child.stdout?.on('data', (/** @type {Buffer} */ chunk) => {
      if (decoder !== proc) return
      queue.push(chunk)
      queued += chunk.length
      if (queued > READ_AHEAD_BYTES) proc.child.stdout?.pause()
    })
    const drained = new Promise((resolve) => proc.child.stdout?.once('close', resolve))
    proc.exit.then(async ({ code, signal }) => {
      if (code === 0) await drained
      if (decoder !== proc || proc.intentional) return
      if (code === 0) decoderDone = true
      else conclude({ kind: 'failed', child: 'ffmpeg', code, signal })
    })
    return proc
  }

  async function conclude(/** @type {TrackEnd} */ end) {
    if (finished || stopped) return
    finished = true
    clearInterval(timer)
    if (end.kind === 'failed') await Promise.all([terminate(player), terminate(decoder)])
    if (!stopped) onEnd(end)
  }

  function retire(/** @type {Proc} */ proc) {
    proc.intentional = true
    retired.push(terminate(proc))
  }

  function restartDecoder(seekSec = 0) {
    retire(decoder)
    queue = []
    queued = 0
    decoderDone = false
    decoder = startDecoder(seekSec)
  }

  function restartBoth() {
    const atSec = clockMs() / 1000
    retire(player)
    stdinClosed = false
    player = startPlayer()
    written = 0
    outputSinceMs = now()
    restartDecoder(isLive ? 0 : atSec)
  }

  const clockMs = () => clockBaseMs + (started && !paused ? now() - clockSinceMs : 0)

  const outputSec = () => (started ? (now() - outputSinceMs) / 1000 : 0)

  function take(/** @type {number} */ n) {
    const parts = []
    let left = n
    while (left > 0) {
      const head = /** @type {Buffer} */ (queue[0])
      if (head.length <= left) {
        parts.push(queue.shift())
        left -= head.length
      } else {
        parts.push(head.subarray(0, left))
        queue[0] = head.subarray(left)
        left = 0
      }
    }
    queued -= n
    return Buffer.concat(/** @type {Buffer[]} */ (parts))
  }

  function feed(/** @type {number} */ n) {
    const chunk = take(n)
    if (!started) {
      started = true
      clockSinceMs = now()
      outputSinceMs = clockSinceMs
    }
    written += n
    player.child.stdin?.write(currentVolume === 100 ? chunk : scaleSamples(chunk, currentVolume))
  }

  function feedSilence() {
    if (!started || stdinClosed) return
    const room = allowedBytes(outputSec() - (LEAD_SEC - SILENCE_LEAD_SEC)) - written
    if (room <= 0) return
    written += room
    player.child.stdin?.write(Buffer.alloc(room))
  }

  function pump() {
    if (stopped || finished) return
    if (paused) return feedSilence()
    const room = allowedBytes(outputSec()) - written
    const n = Math.min(queued - (queued % 4), room)
    if (n > 0) feed(n)
    if (queued <= READ_AHEAD_BYTES) decoder.child.stdout?.resume()
    if (decoderDone && queued < 4 && !stdinClosed) {
      stdinClosed = true
      player.child.stdin?.end()
    }
  }

  return {
    pause() {
      if (paused || stopped || finished) return
      if (started) clockBaseMs += now() - clockSinceMs
      paused = true
      pausedAtMs = now()
    },
    resume() {
      if (!paused || stopped || finished) return
      const long = now() - pausedAtMs > LONG_PAUSE_MS
      paused = false
      clockSinceMs = now()
      if (long && started) restartBoth()
      else if (isLive) restartDecoder()
    },
    setVolume(next) {
      currentVolume = next
    },
    positionSec: () => clockMs() / 1000,
    stop() {
      stopPromise ??= (async () => {
        stopped = true
        clearInterval(timer)
        await Promise.all([terminate(player), terminate(decoder), ...retired])
      })()
      return stopPromise
    },
  }
}

/**
 * @typedef {object} TrackHandle
 * @property {() => void} pause            stops the audio and the audio clock at once and feeds silence to ffplay; a second call does nothing
 * @property {() => void} resume           restarts the audio and the clock; after a pause of more than 30 s it starts ffmpeg (at the position) and ffplay again; isLive: restarts ffmpeg and drops the unwritten PCM
 * @property {(volume: number) => void} setVolume  integer 0..100; applies from the next write
 * @property {() => number} positionSec    the audio clock in seconds, a float
 * @property {() => Promise<void>} stop    SIGTERM both children, SIGKILL after 1000 ms; a second call gives the same promise
 */
