// @ts-check
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { musicDir } from './paths.mjs'
import { LIMITS, liveEntry, needsProbe, sourceOf, parsePlaylist, streamEntry, order as orderOf } from './playlist.mjs'
import { LoadError, getFollowing, probeLive, readStreamHeaders } from './probe.mjs'
import { clampVolume } from './pcm.mjs'
import { capBytes } from './cache-plan.mjs'
import { creditFor, errorOf } from './status-text.mjs'
import { DEFAULT_VOLUME, fileIdentity, loadState, openLog, removeLockOf, saveState } from './state.mjs'

export const DEFAULT_LOFIJAZZ_BASE = 'https://lofijazz.com/playlists/'
export const DEFAULT_PLAYLIST = 'lofijazz:the-whole-night'
export const DEFAULT_COVER_BASE = 'https://lofijazz.com/assets/covers/'
const MAX_FAILURES = 3
const EMPTY_GRACE_MS = 5000
const REQUEST_LIMIT = 65_536
const POSITION_MS = 1000
const SELF_CHECK_MS = 2000
const CACHE_SETTINGS = ['off', '50', '100', '200']

const isInt = (/** @type {string} */ s) => /^-?\d+$/.test(s)
const isPid = (/** @type {string} */ s) => /^\d+$/.test(s) && Number(s) > 0

/** @type {Record<string, (args: string[]) => boolean>} */
const GRAMMAR = {
  join: (a) => a.length === 2 && isPid(a[0]) && a[1] !== '',
  leave: (a) => a.length === 1 && isPid(a[0]),
  play: (a) => a.length === 0,
  pause: (a) => a.length === 0,
  next: (a) => a.length === 0,
  status: (a) => a.length === 0,
  quit: (a) => a.length <= 1,
  watch: (a) => a.length === 0,
  volume: (a) => a.length === 1 && isInt(a[0]),
  playlist: (a) => a.length === 1 && isPlaylistValue(a[0]),
  'default-playlist': (a) => a.length === 1 && a[0] !== 'default' && isPlaylistValue(a[0]),
  shuffle: (a) => a.length === 1 && (a[0] === 'on' || a[0] === 'off'),
  cache: (a) => a.length === 1 && CACHE_SETTINGS.includes(a[0]),
}

/** @param {string} v */
function isPlaylistValue(v) {
  return v === 'default' || v.startsWith('lofijazz:') || /^https?:\/\/\S+$/i.test(v) || path.isAbsolute(v)
}

/**
 * Checks one command of the control protocol.
 *
 * @param {readonly string[]} words - The command name and its arguments, for example `['volume', '50']`.
 * @returns {{ cmd: string, args: string[] } | null} The command, or null when the syntax is wrong.
 */
export function parseCommand(words) {
  const [cmd, ...args] = words
  const check = Object.hasOwn(GRAMMAR, cmd ?? '') ? GRAMMAR[cmd] : undefined
  return check && check(args) ? { cmd, args } : null
}

/**
 * Sends one command to a daemon and waits for the one-line reply.
 *
 * @param {string} socketPath - The socket or pipe path of the daemon.
 * @param {string} cmd - The command name.
 * @param {string[]} args - The command arguments.
 * @param {number} timeoutMs - The time to wait for the reply, in ms.
 * @returns {Promise<{ down: true } | { down: false, ok: boolean, status?: any, code?: string }>} Never rejects; `down` is true when no valid reply comes.
 */
export function askDaemon(socketPath, cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false
    let buf = ''
    const sock = net.connect(socketPath)
    const finish = (/** @type {any} */ value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      sock.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => finish({ down: true }), timeoutMs)
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(`${JSON.stringify({ v: 1, cmd, args })}\n`))
    sock.on('error', () => finish({ down: true }))
    sock.on('close', () => finish({ down: true }))
    sock.on('data', (chunk) => {
      buf += chunk
      const end = buf.indexOf('\n')
      if (end < 0) return
      try {
        finish({ down: false, ...JSON.parse(buf.slice(0, end)) })
      } catch {
        finish({ down: true })
      }
    })
  })
}

/**
 * Connects to a daemon, sends `watch`, and passes each text that the daemon writes to `onText`.
 *
 * @param {string} socketPath - The socket or pipe path of the daemon.
 * @param {(text: string) => void} onText - Called with each piece of the status lines, as it comes.
 * @returns {Promise<void>} Resolves when the connection ends or cannot open. Never rejects.
 */
export function watchDaemon(socketPath, onText) {
  return new Promise((resolve) => {
    const sock = net.connect(socketPath)
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(`${JSON.stringify({ v: 1, cmd: 'watch', args: [] })}\n`))
    sock.on('data', onText)
    sock.on('error', () => resolve())
    sock.on('close', () => resolve())
  })
}

/** @param {unknown} status @returns {string} The status without the position of the track: the part that a change shows. */
function stableKey(status) {
  const s = /** @type {any} */ (status)
  return JSON.stringify({ ...s, track: s.track && { ...s.track, positionSec: 0 } })
}

/**
 * The connections that follow the status. A line goes to each of them at a change of the status and at each position tick.
 *
 * @param {() => any} statusOf - Reads the status now.
 */
function createWatchers(statusOf) {
  const sockets = new Set()
  let lastKey = ''
  const broadcast = (/** @type {any} */ status) => {
    lastKey = stableKey(status)
    const line = `${JSON.stringify(status)}\n`
    for (const sock of sockets) sock.write(line)
  }
  return {
    join(/** @type {net.Socket} */ sock) {
      sockets.add(sock)
      sock.on('close', () => sockets.delete(sock))
      sock.write(`${JSON.stringify(statusOf())}\n`)
    },
    changed() {
      if (sockets.size === 0) return
      const status = statusOf()
      if (stableKey(status) !== lastKey) broadcast(status)
    },
    tick() {
      if (sockets.size === 0) return
      const status = statusOf()
      if (status.state === 'playing') broadcast(status)
    },
  }
}

/**
 * @param {string} location @param {{ fetchImpl: typeof fetch, userAgent: string }} env
 * @returns {Promise<{ stream: { url: string, name: string | null } } | { text: string }>} A bare audio stream, or the playlist text.
 */
async function fetchSource(location, env) {
  const { res, url } = await getFollowing(location, env, LIMITS.fetchMs)
  const info = readStreamHeaders(res.headers)
  if (info.isAudio || info.hasIcy) {
    void res.body?.cancel().catch(() => {})
    return { stream: { url, name: info.name } }
  }
  return { text: await readLimited(res) }
}

/** @param {Response} res */
async function readLimited(res) {
  const chunks = []
  let total = 0
  for await (const chunk of /** @type {any} */ (res.body ?? [])) {
    total += chunk.length
    if (total > LIMITS.bytes) throw new LoadError('playlist-too-large', `over ${LIMITS.bytes} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** @param {string} file */
function readPlaylistFile(file) {
  if (fs.statSync(file).size > LIMITS.bytes) throw new LoadError('playlist-too-large', `${file} over ${LIMITS.bytes} bytes`)
  return fs.readFileSync(file, 'utf8')
}

/** @param {string} location */
function lastSegment(location) {
  const parts = location.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? location
}

/**
 * Loads one playlist value to a source and its entries.
 *
 * @param {string} value - A path, a URL, or `lofijazz:<name>`.
 * @param {{ fetchImpl: typeof fetch, userAgent: string, lofijazzBase: string }} env - The fetch function and the fetch settings.
 * @returns {Promise<{ source: { kind: string, id: string, title: string }, entries: any[], skipped: number } | { code: string, detail: string }>} The loaded list, or the error code and its detail.
 */
async function loadPlaylist(value, { fetchImpl, userAgent, lofijazzBase }) {
  const src = sourceOf(value, lofijazzBase)
  if (!src) return { code: 'playlist-unreadable', detail: `not a playlist source: ${value}` }
  try {
    const remote = /^https?:\/\//i.test(src.location)
    const got = remote ? await fetchSource(src.location, { fetchImpl, userAgent }) : { text: readPlaylistFile(src.location) }
    if ('stream' in got) {
      const entry = streamEntry(got.stream.url, got.stream.name)
      return { source: { kind: src.kind, id: src.id, title: entry.title }, entries: [entry], skipped: 0 }
    }
    const ext = path.extname(src.location.split(/[?#]/)[0]).toLowerCase()
    const base = remote ? src.location : path.dirname(src.location)
    const parsed = parsePlaylist(got.text, { base, ext })
    const title = parsed.title ?? lastSegment(src.location)
    return { source: { kind: src.kind, id: src.id, title }, entries: parsed.entries, skipped: parsed.skipped }
  } catch (/** @type {any} */ e) {
    const code = typeof e?.code === 'string' && e.code.startsWith('playlist-') ? e.code : 'playlist-unreadable'
    return { code, detail: `${src.id}: ${e?.message ?? e}` }
  }
}

/** @param {number} pid */
function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (/** @type {any} */ e) {
    return e?.code !== 'ESRCH'
  }
}

/**
 * The player sessions that keep the daemon alive.
 * @param {{ pid: number, session: string }[]} saved
 */
function createSessions(saved) {
  const startedAt = Date.now()
  const pids = new Map(saved.map((r) => [r.pid, r.session]))
  let joinedOnce = pids.size > 0
  const prune = () => {
    for (const pid of [...pids.keys()]) if (!pidAlive(pid)) pids.delete(pid)
  }
  return {
    count: () => pids.size,
    records: () => [...pids].map(([pid, session]) => ({ pid, session })),
    prune,
    join(/** @type {number} */ pid, /** @type {string} */ session) {
      pids.set(pid, session)
      joinedOnce = true
      prune()
    },
    leave: (/** @type {number} */ pid) => pids.delete(pid),
    mayStop: () => pids.size === 0 && (joinedOnce || Date.now() - startedAt > EMPTY_GRACE_MS),
  }
}

/**
 * @param {() => void} afterJob - Called after each job, whether it succeeded or failed.
 * @returns {<T>(fn: () => Promise<T>) => Promise<T>} A function that runs each given job after the one before it.
 */
function createQueue(afterJob) {
  let tail = Promise.resolve()
  return (fn) => {
    const run = tail.then(fn)
    tail = run.then(() => {}, () => {}).then(afterJob).catch(() => {})
    return run
  }
}

/** @param {string} dir @param {unknown} state @param {(code: string, detail: string) => void} note */
function saveStateQuietly(dir, state, note) {
  try {
    saveState(dir, state)
  } catch (/** @type {any} */ e) {
    note('state-write', e?.message ?? String(e))
  }
}

/**
 * Starts the daemon: listens on the socket and serves the commands of section 3.2 of the contract.
 *
 * @param {object} opts - The daemon options.
 * @param {string} opts.dataDir - The plugin data folder (the daemon uses `<dataDir>/music`).
 * @param {string} opts.socketPath - The socket or pipe path.
 * @param {string} opts.playlist - The playlist value of the settings; `playlist default` restores it.
 * @param {string} opts.cache - The cache setting: `off`, `50`, `100` or `200`.
 * @param {number} opts.pruneMs - The time between two prune ticks, in ms.
 * @param {string} opts.userAgent - The User-Agent of each fetch.
 * @param {string} opts.build - The build id of the player code. The status reports it.
 * @param {string} [opts.lofijazzBase] - The base URL of the lofijazz playlists.
 * @param {string} [opts.coverBase] - The base URL of the site covers.
 * @param {{ detect: Function, startTrack: Function, createCache: Function, artFor: Function, fetchImpl: typeof fetch }} opts.deps - The P2b modules and the fetch function.
 * @returns {Promise<{ close: () => Promise<void>, closed: Promise<void>, ready: Promise<void>, owner: boolean }>} `owner` is false when another daemon already serves this socket.
 * @remarks The daemon writes `state.json`, `daemon.log` and `daemon.lock` in the music folder.
 */
export async function startDaemon(opts) {
  const dir = musicDir(opts.dataDir)
  fs.mkdirSync(dir, { recursive: true })
  const note = openLog(dir)
  const hooks = { onEmpty: () => {}, onChange: () => {} }
  const engine = createEngine({ ...opts, dir, note, hooks })
  const watchers = createWatchers(engine.status)
  hooks.onChange = watchers.changed
  const server = net.createServer()
  const conns = new Set()
  let stopped = false
  let resolveClosed = () => {}
  const closed = new Promise((resolve) => (resolveClosed = () => resolve(undefined)))
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  /** @type {NodeJS.Timeout | undefined} */
  let positionTimer
  /** @type {NodeJS.Timeout | undefined} */
  let selfTimer
  const files = createFiles(opts.socketPath, path.join(dir, 'daemon.lock'), note)

  /** @param {{ orphan: boolean }} how An orphan removes neither the socket path nor the lock. */
  const stop = ({ orphan }) =>
    engine.enqueue(async () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      clearInterval(positionTimer)
      clearInterval(selfTimer)
      await engine.release()
      for (const c of conns) c.destroy()
      const ownPath = files.ownsPath()
      await closeServer(server, opts.socketPath, ownPath)
      if (!orphan) files.removeOwn(ownPath)
      engine.persist()
      resolveClosed()
    })
  const shutdown = () => stop({ orphan: false })

  const selfCheck = () => {
    if (stopped || files.ownsPath()) return
    note('path-taken', 'the socket path is not mine; stopping')
    void stop({ orphan: true })
  }

  /** @param {{ cmd: string, args: string[] }} cmd @returns {Promise<{ reply: object, stop: boolean }>} */
  const execute = async (cmd) => {
    if (stopped) return { reply: { ok: false, code: 'stopping' }, stop: false }
    const result = await engine.dispatch(cmd.cmd, cmd.args)
    return { reply: { ok: true, status: engine.status() }, stop: result.stop }
  }

  const respond = async (/** @type {net.Socket} */ sock, /** @type {string} */ line) => {
    let answer = { reply: /** @type {object} */ ({ ok: false, code: 'bad-command' }), stop: false }
    try {
      const req = JSON.parse(line)
      const cmd = req?.v === 1 && Array.isArray(req.args) ? parseCommand([req.cmd, ...req.args]) : null
      if (cmd?.cmd === 'watch' && !stopped) return watchers.join(sock)
      if (cmd) answer = await execute(cmd)
    } catch (/** @type {any} */ e) {
      note('command-failed', e?.message ?? String(e))
      answer = { reply: { ok: false, code: 'internal' }, stop: false }
    }
    sock.end(`${JSON.stringify(answer.reply)}\n`, () => {
      if (answer.stop) void shutdown()
    })
  }

  server.on('connection', (sock) => {
    conns.add(sock)
    sock.on('close', () => conns.delete(sock))
    sock.on('error', () => {})
    sock.setEncoding('utf8')
    let buf = ''
    sock.on('data', (chunk) => {
      buf += chunk
      if (buf.length > REQUEST_LIMIT) return void sock.destroy()
      const end = buf.indexOf('\n')
      if (end < 0) return
      const line = buf.slice(0, end)
      buf = ''
      sock.removeAllListeners('data')
      void respond(sock, line)
    })
  })

  if (!(await listen(server, opts.socketPath))) {
    return { close: async () => {}, closed: Promise.resolve(), ready: Promise.resolve(), owner: false }
  }
  if (process.platform !== 'win32') fs.chmodSync(opts.socketPath, 0o600)
  files.claim()
  hooks.onEmpty = () => void shutdown()
  timer = setInterval(() => {
    selfCheck()
    void engine.enqueue(() => engine.tick())
  }, opts.pruneMs)
  selfTimer = setInterval(selfCheck, SELF_CHECK_MS)
  positionTimer = setInterval(watchers.tick, POSITION_MS)
  return { close: shutdown, closed, ready: engine.ready, owner: true }
}

/**
 * The socket path and the lock of one daemon, with the identity that proves they are its own.
 *
 * @param {string} socketPath @param {string} lock @param {(code: string, detail: string) => void} note
 */
function createFiles(socketPath, lock, note) {
  /** @type {string | null} */
  let boundIdentity = null
  const ownsPath = () => process.platform === 'win32' || fileIdentity(socketPath) === boundIdentity
  return {
    ownsPath,
    claim() {
      boundIdentity = fileIdentity(socketPath)
      fs.writeFileSync(lock, String(process.pid))
    },
    removeOwn(/** @type {boolean} */ ownPath) {
      if (ownPath) fs.rmSync(socketPath, { force: true })
      else note('socket-not-own', 'left the socket path in place')
      if (!removeLockOf(lock, process.pid)) note('lock-not-own', 'left the lock in place')
    },
  }
}

/**
 * Closes the server. `server.close` unlinks the path that it bound, so a path of another socket moves aside while it runs.
 *
 * @param {net.Server} server @param {string} socketPath @param {boolean} ownPath
 */
function closeServer(server, socketPath, ownPath) {
  const parked = `${socketPath}.${process.pid}.parked`
  const foreign = !ownPath && fileIdentity(socketPath) !== null
  if (foreign) fs.renameSync(socketPath, parked)
  const closed = new Promise((resolve) => server.close(resolve))
  if (foreign) fs.renameSync(parked, socketPath)
  return closed
}

/** @param {net.Server} server @param {string} socketPath */
async function listen(server, socketPath) {
  const once = () =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve(undefined)
      })
    })
  try {
    await once()
    return true
  } catch (/** @type {any} */ e) {
    if (e?.code !== 'EADDRINUSE') throw e
  }
  const probe = await askDaemon(socketPath, 'status', [], 1000)
  if (!probe.down) return false
  fs.rmSync(socketPath, { force: true })
  await once()
  return true
}

/**
 * The player state machine. One queue runs every change in order; `status` reads without the queue.
 *
 * @param {any} ctx - The options of startDaemon, plus `dir` and `note`.
 */
function createEngine(ctx) {
  const { dir, note, deps, userAgent } = ctx
  let settingPlaylist = ctx.playlist || DEFAULT_PLAYLIST
  let sourceIsDefault = true
  const loadEnv = { fetchImpl: deps.fetchImpl, userAgent, lofijazzBase: ctx.lofijazzBase ?? DEFAULT_LOFIJAZZ_BASE }
  const coverBase = ctx.coverBase ?? DEFAULT_COVER_BASE
  const saved = loadState(dir)
  const cache = deps.createCache({ dir: path.join(dir, 'cache'), capBytes: capBytes(ctx.cache), userAgent, fetchImpl: deps.fetchImpl, log: (/** @type {string} */ line) => note('cache', line) })

  const sessions = createSessions(saved.pids)
  let volume = saved.volume ?? DEFAULT_VOLUME
  let shuffle = false
  let bins = null
  let errorCode = /** @type {string | null} */ (null)
  let source = { kind: 'playlist', id: settingPlaylist, title: lastSegment(settingPlaylist) }
  /** @type {any[]} */
  let entries = []
  /** @type {number[]} */
  let order = []
  let pos = 0
  let handle = /** @type {any} */ (null)
  let current = /** @type {{ entry: any, index: number, source: string } | null} */ (null)
  let state = 'idle'
  let art = null
  let failures = 0
  let trackToken = 0
  const enqueue = createQueue(() => ctx.hooks.onChange())

  const persist = () => saveStateQuietly(dir, { v: 1, volume, pids: sessions.records() }, note)

  const ensureBackend = () => {
    if (bins) return true
    const found = deps.detect(process.env.PATH ?? '', process.platform)
    if (found.bins) {
      bins = found.bins
      if (errorCode === 'no-backend') errorCode = null
      return true
    }
    errorCode = 'no-backend'
    note('no-backend', `missing ${found.missing.join(', ')}`)
    return false
  }

  const reorder = () => {
    order = orderOf(entries.length, shuffle)
    pos = current ? Math.max(0, order.indexOf(current.index)) : 0
  }

  const releaseHandle = async () => {
    trackToken++
    const old = handle
    handle = null
    if (old) await old.stop()
  }

  const wrap = (/** @type {number} */ p) => (order.length ? (p + 1) % order.length : 0)

  /** @param {number} index @returns {Promise<any>} The entry at the index, marked live when its headers say so. */
  const probed = async (index) => {
    const entry = entries[index]
    if (!needsProbe(entry)) return entry
    const { live, name } = await probeLive(entry.url, { fetchImpl: deps.fetchImpl, userAgent })
    if (!live) return entry
    entries[index] = liveEntry(entry, name)
    note('probe-live', entries[index].url)
    return entries[index]
  }

  /** @param {number} p */
  const beginTrack = async (p, paused = false) => {
    await releaseHandle()
    pos = p
    const index = order[p]
    const entry = await probed(index)
    const token = trackToken
    const lofijazz = source.kind === 'lofijazz'
    const playSource = lofijazz ? cache.sourceFor(entry.url) : entry.url
    current = { entry, index, source: playSource }
    art = null
    errorCode = null
    handle = deps.startTrack({ bins, source: playSource, isLive: entry.isLive, volume, onEnd: (/** @type {any} */ end) => void enqueue(() => onTrackEnd(token, end)) })
    if (paused) handle.pause()
    state = paused ? 'paused' : 'playing'
    void deps
      .artFor({ bins, artDir: path.join(dir, 'art'), url: entry.url, input: playSource, coverBase, userAgent, fetchImpl: deps.fetchImpl })
      .then((/** @type {any} */ found) => {
        if (token === trackToken) art = found
        ctx.hooks.onChange()
      })
      .catch((/** @type {any} */ e) => note('art-failed', e?.message ?? String(e)))
    if (lofijazz) {
      void cache.prefetch(entries[order[wrap(p)]].url, [playSource]).then((/** @type {any} */ r) => {
        if (r.kind === 'failed' && token === trackToken) errorCode = r.code
        ctx.hooks.onChange()
      })
    }
  }

  /** @param {number} token @param {any} end */
  const onTrackEnd = async (token, end) => {
    if (token !== trackToken) return
    handle = null
    const wasPaused = state === 'paused'
    if (end.kind === 'ended') {
      failures = 0
      return beginTrack(wrap(pos), wasPaused)
    }
    failures++
    note('track-failed', `child=${end.child} code=${end.code} signal=${end.signal} count=${failures}`)
    if (failures < MAX_FAILURES) return beginTrack(wrap(pos), wasPaused)
    failures = 0
    state = 'idle'
    current = null
    art = null
    errorCode = 'track-failed'
  }

  /** @param {string} value */
  const replaceSource = async (value, keepPaused = false) => {
    const loaded = await loadPlaylist(value === 'default' ? settingPlaylist : value, loadEnv)
    if (!('source' in loaded)) {
      errorCode = loaded.code
      note(loaded.code, loaded.detail)
      return false
    }
    if (loaded.skipped > 0) note('playlist-skipped', `${loaded.skipped} entries skipped in ${loaded.source.id}`)
    const before = state
    await releaseHandle()
    source = loaded.source
    entries = loaded.entries
    current = null
    art = null
    pos = 0
    state = 'idle'
    errorCode = null
    sourceIsDefault = value === 'default'
    reorder()
    const resumes = before === 'playing' || (keepPaused && before === 'paused')
    if (resumes && ensureBackend()) await beginTrack(0, before === 'paused')
    return true
  }

  const setDefaultPlaylist = async (/** @type {string} */ value) => {
    if (value === settingPlaylist) return
    settingPlaylist = value
    if (sourceIsDefault) await replaceSource('default', true)
  }

  const play = async () => {
    if (state === 'playing') return
    if (state === 'paused') {
      handle.resume()
      state = 'playing'
      return
    }
    if (!ensureBackend()) return
    if (!entries.length && !(await replaceSource('default'))) return
    failures = 0
    await beginTrack(pos)
  }

  const next = async () => {
    if (state === 'idle') return
    failures = 0
    await beginTrack(wrap(pos))
  }

  const setVolume = (/** @type {string} */ raw) => {
    volume = clampVolume(Number(raw))
    handle?.setVolume(volume)
    persist()
  }

  const setCache = async (/** @type {string} */ setting) => {
    const result = await cache.setCap(capBytes(setting), current ? [current.source] : [])
    if (result.kind === 'failed') errorCode = result.code
  }

  const join = (/** @type {string[]} */ [pid, session]) => {
    sessions.join(Number(pid), session)
    persist()
  }

  /** @type {Record<string, (args: string[]) => any>} */
  const commands = {
    join: (a) => join(a),
    play,
    pause: () => {
      if (state !== 'playing') return
      handle.pause()
      state = 'paused'
    },
    next,
    volume: (a) => setVolume(a[0]),
    playlist: (a) => replaceSource(a[0]),
    'default-playlist': (a) => setDefaultPlaylist(a[0]),
    shuffle: (a) => {
      shuffle = a[0] === 'on'
      reorder()
    },
    cache: (a) => setCache(a[0]),
    leave: (a) => {
      sessions.leave(Number(a[0]))
      persist()
      return { stop: sessions.mayStop() }
    },
    quit: (a) => (a[0] !== undefined && a[0] === ctx.build ? {} : { stop: true }),
    status: () => {},
  }

  /** @param {string} cmd @param {string[]} args @returns {Promise<{ stop: boolean }>} */
  const dispatch = (cmd, args) =>
    enqueue(async () => {
      const result = await commands[cmd](args)
      return { stop: result?.stop === true }
    })

  const status = () => ({
    v: 1,
    build: ctx.build,
    state,
    sessions: sessions.count(),
    source: { id: source.id, kind: source.kind, title: source.title, tracks: entries.length },
    track: current && handle ? { index: current.index, title: current.entry.title, artist: current.entry.artist, durationSec: current.entry.durationSec, positionSec: Math.floor(handle.positionSec()), isLive: current.entry.isLive } : null,
    volume,
    shuffle,
    credit: current ? creditFor(current.entry.url) : null,
    art,
    error: errorCode ? errorOf(errorCode, process.platform) : null,
  })

  ensureBackend()
  const ready = enqueue(async () => {
    const loaded = await loadPlaylist(settingPlaylist, loadEnv)
    if (!('source' in loaded)) {
      errorCode = errorCode ?? loaded.code
      return note(loaded.code, loaded.detail)
    }
    source = loaded.source
    entries = loaded.entries
    reorder()
  })

  const tick = async () => {
    sessions.prune()
    persist()
    if (sessions.mayStop()) ctx.hooks.onEmpty()
  }

  return { enqueue, dispatch, status, persist, ready, tick, release: releaseHandle }
}
