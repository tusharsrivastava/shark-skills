// @ts-check
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { codeWatch } from './code-watch.mjs'
import { createOps, createSessions } from './daemon-ops.mjs'
import { OpError } from './daemon-shared.mjs'
import { requestMessage } from './format.mjs'
import { createSlackEvents } from './slack-events.mjs'
import { createSlackOut } from './slack-out.mjs'

export { NO_WORKER_NOTICE } from './format.mjs'
export { ALERT_INTERVAL_MS, PROTOCOL } from './daemon-ops.mjs'
export { TEXT_MAX } from './daemon-shared.mjs'

export const HEARTBEAT_DEAD_MS = 90_000
export const IDLE_EXIT_MS = 12 * 60 * 60 * 1000
export const LOG_TEXT_MAX = 80
const SLACK_API = 'https://slack.com/api'
const APPROVAL_OPS = new Set(['approve', 'approved', 'yes', 'grant-yes', 'allow', 'reply-as'])

/**
 * @typedef {import('./daemon-shared.mjs').Routing} Routing
 * @typedef {import('./daemon-shared.mjs').Session} Session
 */

/**
 * Returns the data folder of the daemon.
 *
 * @param {NodeJS.ProcessEnv} [env] - The environment. `SHARK_SLACK_HOME` wins.
 */
export function slackHome(env = process.env) {
  return env.SHARK_SLACK_HOME || join(homedir(), 'Library', 'Application Support', 'shark-slack')
}

/**
 * Reads one token from the macOS Keychain.
 *
 * @param {'bot' | 'app'} kind - The token kind.
 * @returns {Promise<string>} The token.
 */
export function readKeychainToken(kind) {
  return new Promise((resolve, reject) => {
    execFile('security', ['find-generic-password', '-s', 'shark-slack', '-a', kind, '-w'], (err, out) =>
      err ? reject(new Error(`keychain: no ${kind} token`)) : resolve(out.trim()),
    )
  })
}

/** The least gap between the wall clock and the monotonic clock, in ms, that counts as a sleep of the machine. */
const SLEEP_GAP_MS = 30_000

/**
 * Makes a sleep detector: the monotonic clock stops while the machine sleeps, and the wall clock does not.
 *
 * @param {() => number} [now] - The wall clock in ms. Default `Date.now`. @param {() => number} [monotonic] - The monotonic clock in ms. Default `performance.now`.
 * @returns A function that gives the ms slept since its last call, or 0.
 * @example const slept = sleepDetector(Date.now, () => performance.now()) // slept() === 0 while awake
 */
function sleepDetector(now = Date.now, monotonic = () => performance.now()) {
  let last = { wall: now(), mono: monotonic() }
  return () => {
    const next = { wall: now(), mono: monotonic() }
    const gap = next.wall - last.wall - (next.mono - last.mono)
    last = next
    return gap >= SLEEP_GAP_MS ? gap : 0
  }
}

/**
 * Moves the last heartbeat of each session forward by the time slept, so that a sleep does not kill a live session.
 *
 * @param {Map<string, { lastSeen: number }>} sessions - The registered sessions. @param {number} slept - The ms slept.
 * @returns True when the machine slept.
 */
function graceAfterSleep(sessions, slept) {
  for (const s of sessions.values()) s.lastSeen += slept
  return slept > 0
}

/**
 * @param {NonNullable<Parameters<typeof startDaemon>[0]>} options - The options of `startDaemon`.
 * @returns The settings of `startDaemon` with each unset option at its default.
 */
async function withDefaults(options) {
  return {
    home: options.home ?? slackHome(),
    slackBase: options.slackBase ?? SLACK_API,
    readToken: options.readToken ?? readKeychainToken,
    WebSocketImpl: options.WebSocketImpl ?? WebSocket,
    now: options.now ?? Date.now,
    slept: sleepDetector(options.now, options.monotonic),
    code: codeWatch(options.readBuild, options.version),
    sweepMs: options.sweepMs ?? 5_000,
    idleExitMs: options.idleExitMs ?? IDLE_EXIT_MS,
    onExit: options.onExit ?? (() => process.exit(0)),
    threads: options.threads ?? (await import('./threads.mjs')),
  }
}

/**
 * @param {string} logPath - The log file.
 * @param {() => number} now - The clock in milliseconds.
 * @param {string[]} secrets - The tokens to hide. The caller adds to it later.
 * @returns A function that appends one JSON line. It cuts `text` fields and hides each secret.
 */
function createLogger(logPath, now, secrets) {
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  return (event, fields = {}) => {
    const cut = Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, k === 'text' && typeof v === 'string' ? v.slice(0, LOG_TEXT_MAX) : v]),
    )
    let line = JSON.stringify({ at: new Date(now()).toISOString(), event, ...cut })
    for (const s of secrets) line = line.split(s).join('[token]')
    try {
      appendFileSync(logPath, `${line}\n`, { mode: 0o600 })
    } catch {
      return
    }
  }
}

/**
 * Tells whether a request is in work: a restart sends such a request back to its approver.
 *
 * @param {{ requests: Record<string, { state: string }> }} state - The state from `threads.fold`.
 */
const hasWork = (state) => Object.values(state.requests).some((r) => r.state === 'working')

/** Starts a fresh daemon process from this file. */
function spawnSelf() {
  spawn(process.execPath, [fileURLToPath(import.meta.url)], { detached: true, stdio: 'ignore', env: process.env }).unref()
}

/** @param {import('node:net').Server} server @param {string} sockPath */
function listenOn(server, sockPath) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(sockPath, () => resolve(undefined))
  })
}

/**
 * Starts the daemon: the socket server and the Slack connection.
 *
 * @param {object} [options] - Injection points. Tests set all of them.
 * @param {string} [options.home] - The data folder.
 * @param {string} [options.slackBase] - The Slack Web API base URL.
 * @param {(kind: 'bot' | 'app') => Promise<string>} [options.readToken] - The token source.
 * @param {() => Promise<Routing> | Routing} [options.getRouting] - Replaces the routing of the most recent `hello`. Tests use it.
 * @param {typeof WebSocket} [options.WebSocketImpl] - The WebSocket class.
 * @param {any} [options.threads] - The thread service module (contract section 3).
 * @param {() => number} [options.now] - The clock in milliseconds.
 * @param {() => number} [options.monotonic] - The monotonic clock in ms, which stops while the machine sleeps. Default `performance.now`.
 * @param {() => string} [options.readBuild] - Gives the build of the daemon files on disk. Default: the build of this folder.
 * @param {string} [options.version] - The plugin version of the daemon. Default: the version of `plugin.json`.
 * @param {number} [options.sweepMs] - The interval of the dead-session, idle and old-code check.
 * @param {number} [options.idleExitMs] - The idle time without a session before the daemon exits.
 * @param {number} [options.reconnectMs] - The first reconnect delay. It doubles up to 30 s.
 * @param {() => void} [options.onExit] - Called after the daemon stopped by itself.
 * @param {() => void} [options.restart] - Starts a fresh daemon process. The default spawns this file.
 * @returns The handle: `sock`, `ready`, `stop`, `sweep`, `sessions`, `home`, `store`.
 * @throws An `already-running` error when a live daemon holds the socket.
 */
export async function startDaemon(options = {}) {
  const { home, slackBase, readToken, WebSocketImpl, now, slept, code, sweepMs, idleExitMs, onExit, threads } = await withDefaults(options)
  /** @type {import('./daemon-ops.mjs').DaemonState} */
  const state = { routing: { channels: {}, owner: '', allow: [], approvers: [] }, idleSince: now() }
  const getRouting = options.getRouting ?? (() => state.routing)
  const sockPath = join(home, 'daemon.sock')

  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
  const store = threads.openStore(join(home, 'threads.jsonl'))
  const recovered = threads.recover(store)

  /** @type {string[]} */
  const secrets = []
  const log = createLogger(join(home, 'daemon.log'), now, secrets)

  /** @type {Map<string, Session>} */
  const sessions = new Map()
  /** @type {Set<import('node:net').Socket>} */
  const conns = new Set()
  let stopped = false
  const out = createSlackOut({ home, slackBase, readToken, now, log, secrets, threads, store, getRouting })
  const live = createSessions({ sessions, state, now, threads, store, log })
  const events = createSlackEvents({ threads, store, log, getRouting, out, live })
  const ops = createOps({ sessions, state, now, threads, store, log, code, getRouting, out, live, restartSelf })

  // ---- Slack connection --------------------------------------------------

  /** @type {WebSocket | undefined} */
  let ws
  let reconnectDelay = options.reconnectMs ?? 1000
  const reconnectBase = reconnectDelay
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let reconnectTimer
  /** @type {() => void} */
  let markReady = () => {}
  const ready = new Promise((resolve) => {
    markReady = () => resolve(undefined)
  })

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      void connectSlack()
    }, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, 30_000)
  }

  /** @param {string} raw */
  async function onEnvelope(raw) {
    const env = JSON.parse(raw)
    if (env.envelope_id) ws?.send(JSON.stringify({ envelope_id: env.envelope_id }))
    if (env.type === 'hello') {
      reconnectDelay = reconnectBase
      await events.catchUp()
      markReady()
    } else if (env.type === 'disconnect') ws?.close()
    else if (env.type === 'events_api' && env.payload?.event?.type === 'message') await events.onMessage(env.payload.event)
  }

  async function connectSlack() {
    if (stopped) return
    try {
      await events.learnSelf()
      const { url } = await out.api('apps.connections.open', 'app')
      const socket = new WebSocketImpl(url)
      ws = socket
      socket.addEventListener('message', (e) => {
        code.track(onEnvelope(String(e.data))).catch((err) => log('slack.envelope_failed', { error: String(err) }))
      })
      socket.addEventListener('close', () => {
        log('slack.closed')
        if (ws === socket) scheduleReconnect()
      })
    } catch (err) {
      log('slack.connect_failed', { error: String(err) })
      scheduleReconnect()
    }
  }

  // ---- Socket ops --------------------------------------------------------

  /** @param {import('node:net').Socket} conn @param {any} msg */
  async function dispatch(conn, msg) {
    const reply = { id: msg?.id ?? null }
    try {
      if (APPROVAL_OPS.has(msg?.op)) throw new OpError('forbidden', 'approvals and grants come only from Slack events')
      const handler = Object.hasOwn(ops, msg?.op) ? ops[msg.op] : null
      if (!handler) throw new OpError('unknown-op', `unknown op ${msg?.op}`)
      conn.write(`${JSON.stringify({ ...reply, ok: true, ...(await handler(msg, conn)) })}\n`)
    } catch (err) {
      const code = typeof (/** @type {any} */ (err)).code === 'string' ? /** @type {any} */ (err).code : 'internal'
      log('socket.error', { op: msg?.op, code, error: String(err) })
      conn.write(`${JSON.stringify({ ...reply, ok: false, error: code, message: String(err instanceof Error ? err.message : err) })}\n`)
    }
  }

  /** @param {import('node:net').Socket} conn */
  function onConnection(conn) {
    conns.add(conn)
    let buffer = ''
    conn.setEncoding('utf8')
    conn.on('data', (chunk) => {
      buffer += chunk
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          msg = { op: '<bad-json>' }
        }
        void code.track(dispatch(conn, msg))
      }
    })
    conn.on('close', () => conns.delete(conn))
    conn.on('error', () => conn.destroy())
  }

  // ---- Lifecycle ---------------------------------------------------------

  function sweep() {
    const why = code.due()
    if (why && !hasWork(threads.fold(store))) return void restartSelf(why)
    if (graceAfterSleep(sessions, slept())) log('daemon.woke')
    for (const [id, s] of sessions) {
      if (now() - s.lastSeen <= HEARTBEAT_DEAD_MS) continue
      threads.markDead(store, { session: id })
      live.dropSession(id)
      log('session.dead', { session: id })
    }
    for (const r of threads.expire(store, now()).expired) {
      log('request.expired', { request: r.request })
      void out.postQuietly(r.channel, r.thread, requestMessage.expired())
    }
    if (state.idleSince !== null && now() - state.idleSince >= idleExitMs) {
      log('daemon.idle_exit')
      void stop().then(onExit)
    }
  }

  async function stop() {
    stopped = true
    clearInterval(sweepTimer)
    clearTimeout(reconnectTimer)
    const socket = ws
    ws = undefined
    socket?.close()
    for (const c of conns) c.destroy()
    await new Promise((resolve) => server.close(resolve))
    try {
      unlinkSync(sockPath)
    } catch {}
    log('daemon.stop')
  }

  /** @param {'protocol' | 'files' | 'client'} why `client`: the newer client starts the daemon of its own code. */
  async function restartSelf(why) {
    log('daemon.restart', { why })
    await stop()
    if (why !== 'client') (options.restart ?? spawnSelf)()
    onExit()
  }

  await clearStaleSock(sockPath)
  const server = createServer(onConnection)
  await listenOn(server, sockPath)
  chmodSync(sockPath, 0o600)
  const sweepTimer = setInterval(sweep, sweepMs)
  log('daemon.start', { sock: sockPath, version: code.version })
  for (const r of recovered.reverted) void out.postQuietly(r.channel, r.thread, requestMessage.restarted())
  void connectSlack()

  return { sock: sockPath, ready, stop, sweep, sessions, home, store }
}

/**
 * Removes a socket file that no daemon answers on.
 *
 * @param {string} sockPath - The socket path.
 * @throws An `already-running` error when a daemon answers.
 */
async function clearStaleSock(sockPath) {
  const alive = await new Promise((resolve) => {
    const probe = connect(sockPath)
    probe.once('connect', () => (probe.destroy(), resolve(true)))
    probe.once('error', () => resolve(false))
  })
  if (alive) throw Object.assign(new Error(`a daemon already answers on ${sockPath}`), { code: 'already-running' })
  try {
    unlinkSync(sockPath)
  } catch {}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startDaemon().catch((err) => {
    console.error(err.message)
    process.exit(err.code === 'already-running' ? 0 : 1)
  })
}
