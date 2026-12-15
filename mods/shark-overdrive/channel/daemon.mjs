// @ts-check
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, chmodSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { codeWatch } from './code-watch.mjs'
import { attachmentName, awayReportMessage, escalationMessage, escalationReplyMessage, periodRootMessage, requestMessage } from './format.mjs'

export { NO_WORKER_NOTICE } from './format.mjs'

export const PROTOCOL = 1
export const HEARTBEAT_DEAD_MS = 90_000
export const IDLE_EXIT_MS = 12 * 60 * 60 * 1000
export const TEXT_MAX = 3500
export const LOG_TEXT_MAX = 80
export const ALERT_INTERVAL_MS = 3_600_000
const SLACK_API = 'https://slack.com/api'
const APPROVAL_OPS = new Set(['approve', 'approved', 'yes', 'grant-yes', 'allow', 'reply-as'])

/**
 * @typedef {{ channels: Record<string, string>, owner: string, allow: string[], approvers: string[], parallel?: number }} Routing
 * @typedef {'standby' | 'client'} Role
 * @typedef {{ repo: string, pid: number, lastSeen: number, role: Role, conn: import('node:net').Socket }} Session
 */

/** @param {unknown} role @returns {Role | undefined} The role, or undefined when `role` is neither value. */
const roleOf = (role) => (role === 'standby' || role === 'client' ? role : undefined)

class OpError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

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

/** @param {string} a @param {string} b */
const tsAfter = (a, b) => BigInt(a.replace('.', '')) > BigInt(b.replace('.', ''))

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
  /** @type {Routing} */
  let helloRouting = { channels: {}, owner: '', allow: [], approvers: [] }
  const getRouting = options.getRouting ?? (() => helloRouting)
  const sockPath = join(home, 'daemon.sock')
  const logPath = join(home, 'daemon.log')

  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
  const store = threads.openStore(join(home, 'threads.jsonl'))
  const recovered = threads.recover(store)

  /** @type {string[]} */
  const secrets = []
  const log = createLogger(logPath, now, secrets)

  /** @type {Map<string, Session>} */
  const sessions = new Map()
  /** @type {Set<import('node:net').Socket>} */
  const conns = new Set()
  let idleSince = /** @type {number | null} */ (now())
  let stopped = false

  /** @param {string} method @param {'bot' | 'app'} kind @param {Record<string, unknown>} [args] @param {'GET' | 'POST' | 'FORM'} [verb] */
  async function api(method, kind, args = {}, verb = 'POST') {
    const token = await readToken(kind)
    if (!secrets.includes(token)) secrets.push(token)
    const headers = { Authorization: `Bearer ${token}` }
    const form = new URLSearchParams(/** @type {any} */ (args))
    const res =
      verb === 'GET'
        ? await fetch(`${slackBase}/${method}?${form}`, { headers })
        : await fetch(`${slackBase}/${method}`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': verb === 'FORM' ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
            body: verb === 'FORM' ? form : JSON.stringify(args),
          })
    const body = /** @type {any} */ (await res.json())
    if (!body.ok) throw new OpError('slack', `${method}: ${body.error ?? res.status}`)
    return body
  }

  /** @param {string} text */
  function cutText(text) {
    if (text.length <= TEXT_MAX) return text
    const path = join(home, `long-${now()}.txt`)
    writeFileSync(path, text, { mode: 0o600 })
    const tail = `\n(cut; full text in ${path})`
    return text.slice(0, TEXT_MAX - tail.length) + tail
  }

  /** @param {string} channel @param {string | undefined} thread @param {string} text @param {unknown[]} [blocks] Block Kit blocks; `text` is then the notification text. */
  async function postMessage(channel, thread, text, blocks) {
    const body = await api('chat.postMessage', 'bot', { channel, text: cutText(text), ...(thread ? { thread_ts: thread } : {}), ...(blocks ? { blocks } : {}) })
    log('slack.post', { channel, thread, ts: body.ts, text })
    return { channel: /** @type {string} */ (body.channel ?? channel), ts: /** @type {string} */ (body.ts) }
  }

  /**
   * Uploads `content` as a file into a thread; the file's message is `message.blocks`, else `message.text`. The bot token goes only to Slack's API, never to the upload URL.
   * @param {string} channel @param {string} thread @param {{ text: string, blocks?: unknown[] }} message @param {string} name @param {string} content
   */
  async function uploadFile(channel, thread, message, name, content) {
    const bytes = Buffer.from(content, 'utf8')
    const target = await api('files.getUploadURLExternal', 'bot', { filename: name, length: bytes.length }, 'FORM')
    const sent = await fetch(target.upload_url, { method: 'POST', body: bytes })
    if (!sent.ok) throw new OpError('slack', `upload: ${sent.status}`)
    await api('files.completeUploadExternal', 'bot', { files: [{ id: target.file_id, title: name }], channel_id: channel, thread_ts: thread, ...(message.blocks ? { blocks: JSON.stringify(message.blocks) } : { initial_comment: message.text.slice(0, TEXT_MAX) }) })
    return /** @type {string} */ (target.file_id)
  }

  /**
   * Posts a message with the full answer as a file. The answer is kept in the home folder first; when the upload fails, the message goes out with that path.
   * @param {string} channel @param {string | undefined} thread @param {{ text: string, blocks?: unknown[] }} message The text, and the Block Kit blocks that replace it when given.
   * @param {string} content @param {string} [label] The first word of the file name. Default `answer`.
   */
  async function postWithAttachment(channel, thread, message, content, label) {
    const request = Object.values(threads.fold(store).requests).find((r) => r.channel === channel && r.thread === thread)?.id
    const name = attachmentName({ request, label, at: now() })
    const path = join(home, `${now()}-${name}`)
    writeFileSync(path, content, { mode: 0o600 })
    try {
      if (!thread) throw new OpError('bad-args', 'an attachment needs a thread')
      const file = await uploadFile(channel, thread, message, name, content)
      log('slack.upload', { channel, thread, file, name })
      return { channel, file }
    } catch (err) {
      log('slack.upload_failed', { channel, thread, error: String(err), path })
      const { text, blocks } = message
      if (blocks) return postMessage(channel, thread, text, [...blocks, { type: 'context', elements: [{ type: 'mrkdwn', text: `:page_facing_up: The upload failed; full report: \`${path}\`` }] }])
      return postMessage(channel, thread, `${text}\n(full text: ${path})`)
    }
  }

  /** @param {string} channel @param {string | undefined} thread @param {string} text @param {string | undefined} attachment */
  const deliver = (channel, thread, text, attachment) =>
    attachment ? postWithAttachment(channel, thread, { text }, attachment) : postMessage(channel, thread, text)

  /** @param {string | undefined} channel @param {string | undefined} thread @param {{ text: string, blocks?: unknown[] }} message */
  async function postQuietly(channel, thread, message) {
    if (!channel) return
    try {
      await postMessage(channel, thread, message.text, message.blocks)
    } catch (err) {
      log('slack.post_failed', { channel, error: String(err) })
    }
  }

  /** @param {Routing} routing */
  const allowedUsers = (routing) => (routing.owner ? [routing.owner, ...routing.allow] : routing.allow)
  /** @param {Routing} routing @param {string} user */
  const isAllowed = (routing, user) => allowedUsers(routing).includes(user)

  /** @type {Map<string, string>} */
  const dmOf = new Map()
  /** @returns {Promise<string | undefined>} The channel ID of the owner DM, opened once for each owner. */
  async function ownerDm() {
    const { owner } = await getRouting()
    if (!owner) return undefined
    if (!dmOf.has(owner)) dmOf.set(owner, (await api('conversations.open', 'bot', { users: owner })).channel.id)
    return dmOf.get(owner)
  }
  let lastAlertAt = -Infinity

  /** @param {string} sessionId @param {Record<string, unknown>} message */
  function pushTo(sessionId, message) {
    const target = sessions.get(sessionId)
    if (!target) return false
    target.conn.write(`${JSON.stringify(message)}\n`)
    return true
  }

  /** @param {string | undefined} repo */
  const sessionOfRepo = (repo) => [...sessions].find(([, s]) => s.repo === repo)?.[0]

  /** @param {string | undefined} repo @returns {string | undefined} The session of the repository that serves team posts. */
  const standbyOfRepo = (repo) => [...sessions].find(([, s]) => s.repo === repo && s.role === 'standby')?.[0]

  /** @param {string} sessionId Pushes the untriaged posts of the repository to the session, when it is the standby of that repository. */
  function pushWaitingPosts(sessionId) {
    const s = sessions.get(sessionId)
    if (!s || standbyOfRepo(s.repo) !== sessionId) return
    const waiting = threads.untriaged(store, s.repo)
    for (const r of waiting) pushTo(sessionId, { request: r.id, duplicate: false, push: 'post', channel: r.channel, user: r.user, thread: r.thread, text: r.text })
    if (waiting.length) log('slack.waiting_pushed', { session: sessionId, count: waiting.length })
  }

  /** @param {string} id */
  const requestOf = (id) => threads.fold(store).requests?.[id]

  /** @param {string} channel */
  function cursorOf(channel) {
    return /** @type {string | undefined} */ (threads.fold(store).cursors?.[channel])
  }

  /** @param {string} channel @param {string} ts */
  function advanceCursor(channel, ts) {
    const current = cursorOf(channel)
    if (!current || tsAfter(ts, current)) threads.record(store, { type: 'cursor', channel, ts })
  }

  // ---- Slack events ------------------------------------------------------

  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string | undefined} */
  let selfUser

  /** @param {any} event @param {Routing} routing @returns {string | null} The drop reason, or null. */
  function dropReason(event, routing) {
    const isDm = event.channel_type === 'im'
    if (isDm ? !('dm' in routing.channels) || !isAllowed(routing, event.user) : !(event.channel in routing.channels))
      return 'channel'
    if (event.bot_id || event.subtype || (selfUser && event.user === selfUser)) return 'bot-or-edit'
    return null
  }

  /** @param {any} event */
  async function onMessage(event) {
    const routing = await getRouting()
    const key = `${event.channel}:${event.ts}`
    const reason = dropReason(event, routing)
    if (reason) return log('slack.drop', { reason, channel: event.channel, ts: event.ts })
    if (seen.has(key)) return
    seen.add(key)
    if (seen.size > 2000) seen.delete(/** @type {string} */ (seen.values().next().value))
    advanceCursor(event.channel, event.ts)
    const isReply = event.thread_ts && event.thread_ts !== event.ts
    log('slack.event', { channel: event.channel, user: event.user, ts: event.ts, reply: Boolean(isReply), text: event.text })
    if (isReply) return onReply(event, routing)
    const dm = event.channel_type === 'im'
    const repo = routing.channels[dm ? 'dm' : event.channel]
    const result = threads.onPost(store, { repo, channel: event.channel, thread: event.ts, user: event.user, text: event.text ?? '' })
    const target = standbyOfRepo(repo)
    if (target) pushTo(target, { ...result, push: 'post', channel: event.channel, user: event.user, thread: event.ts, text: event.text })
  }

  /** @param {string} text */
  const withoutBotMention = (text) => (selfUser ? text.split(`<@${selfUser}>`).join('').trim() : text.trim())

  /** @param {any} event @param {Routing} routing */
  async function onReply(event, routing) {
    const reply = { channel: event.channel, thread: event.thread_ts, user: event.user, text: withoutBotMention(event.text ?? ''), ts: event.ts }
    const result = threads.onThreadReply(store, reply, { approvers: routing.approvers, allow: allowedUsers(routing) })
    const state = threads.fold(store)
    const holder = state.requests[result.request ?? result.id] ?? state.escalations[result.escalation ?? result.id]
    log('slack.reply', { channel: event.channel, kind: result.kind, target: holder?.id })
    const handler = replyHandlers[result.kind]
    return handler?.({ event, reply, result, holder })
  }

  /** @typedef {{ event: any, reply: any, result: any, holder: any }} ReplyCase */

  /** @param {ReplyCase} c */
  async function replyNotApprover({ event }) {
    return postQuietly(event.channel, event.thread_ts, requestMessage.notApprover(await getRouting()))
  }

  /** @param {ReplyCase} c */
  async function replyApproved({ event, result, holder }) {
    await postQuietly(event.channel, event.thread_ts, requestMessage.approved(event))
    const target = sessionOfRepo(holder?.repo)
    const limit = (await getRouting()).parallel
    if (!target || !threads.claim(store, { target: holder.id, session: target, limit }).claimed) return false
    return pushTo(target, { ...result, push: 'approved', channel: event.channel, thread: event.thread_ts })
  }

  /** @param {ReplyCase} c */
  function replyRetriage({ reply, result, holder }) {
    const target = sessionOfRepo(holder?.repo)
    return target && pushTo(target, { ...result, ...reply, push: 'reply' })
  }

  /** @param {ReplyCase} c */
  function replyForward({ event, reply, result, holder }) {
    if (result.sessionGone) return postQuietly(event.channel, event.thread_ts, requestMessage.noWorker())
    if (holder?.claimedBy) pushTo(holder.claimedBy, { ...result, ...reply, push: 'reply' })
    const isGranted = result.kind === 'granted'
    if (!isGranted && result.target !== 'escalation') return
    const { kind, tool, id: escalation } = holder
    return postQuietly(event.channel, event.thread_ts, escalationReplyMessage({ kind, tool, escalation, user: event.user, words: reply.text, isGranted }))
  }

  const replyHandlers = {
    'not-approver': replyNotApprover,
    approved: replyApproved,
    retriage: replyRetriage,
    direction: replyForward,
    granted: replyForward,
  }

  /** @param {string} channel @param {boolean} isDm */
  async function catchUpChannel(channel, isDm) {
    const since = cursorOf(channel)
    if (!since) return 0
    const history = await api('conversations.history', 'bot', { channel, oldest: since }, 'GET')
    /** @type {any[]} */
    const missed = [...history.messages]
    for (const m of history.messages) {
      if (!m.reply_count) continue
      const replies = await api('conversations.replies', 'bot', { channel, ts: m.thread_ts ?? m.ts, oldest: since }, 'GET')
      missed.push(...replies.messages.filter((/** @type {any} */ r) => r.ts !== (m.thread_ts ?? m.ts)))
    }
    const fresh = missed.filter((m) => tsAfter(m.ts, since)).sort((a, b) => (tsAfter(a.ts, b.ts) ? 1 : -1))
    for (const m of fresh) await onMessage({ channel_type: isDm ? 'im' : 'channel', ...m, channel })
    log('slack.catch_up', { channel, since, events: fresh.length })
    return fresh.length
  }

  async function catchUp() {
    const routing = await getRouting()
    const dm = await ownerDm().catch(() => undefined)
    const channels = Object.keys(routing.channels).filter((c) => c !== 'dm')
    for (const channel of dm ? [...channels, dm] : channels) {
      try {
        await catchUpChannel(channel, channel === dm)
      } catch (err) {
        log('slack.catch_up_failed', { channel, error: String(err) })
      }
    }
  }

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
      await catchUp()
      markReady()
    } else if (env.type === 'disconnect') ws?.close()
    else if (env.type === 'events_api' && env.payload?.event?.type === 'message') await onMessage(env.payload.event)
  }

  async function connectSlack() {
    if (stopped) return
    try {
      selfUser ??= (await api('auth.test', 'bot')).user_id
      const { url } = await api('apps.connections.open', 'app')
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

  /** @param {string} sessionId */
  function liveSession(sessionId) {
    const s = sessions.get(sessionId)
    if (!s) throw new OpError('unknown-session', `session ${sessionId} is not registered`)
    return s
  }

  /** @param {string} sessionId */
  function dropSession(sessionId) {
    sessions.delete(sessionId)
    if (!sessions.size) idleSince = now()
  }

  /** @param {string | undefined} since @param {string | undefined} channel @param {'standby' | undefined} [period] */
  async function ensurePeriodThread(since, channel, period, repo) {
    if (!since || !channel) throw new OpError('no-owner', 'no owner DM: routing.owner is empty')
    if (threads.periodThread(store, { since })) return
    const message = periodRootMessage({ since, period, repo })
    const root = await postMessage(channel, undefined, message.text, message.blocks)
    threads.periodThread(store, { since, channel: root.channel, thread: root.ts })
  }

  /** Uploads the Markdown digest into the period thread as one message whose body is the away report blocks. @param {{ channel: string, thread: string }} period @param {any} report */
  async function postReport(period, report) {
    const message = awayReportMessage(report)
    if (typeof report.digest !== 'string' || report.digest === '') return postMessage(period.channel, period.thread, message.text, message.blocks)
    return postWithAttachment(period.channel, period.thread, message, report.digest, 'away-report')
  }

  /** @param {any} m */
  async function escalate(m) {
    liveSession(m.session)
    if (!m.request) {
      if (!m.since) throw new OpError('bad-args', 'escalate without a request needs `since`')
      await ensurePeriodThread(m.since, await ownerDm(), m.period === 'standby' ? 'standby' : undefined, sessions.get(m.session)?.repo)
    }
    const { op: _op, id: _id, ...call } = m
    const result = threads.escalate(store, call)
    if (!result.reused) {
      const message = escalationMessage({ ...m, escalation: result.escalation })
      await postQuietly(result.channel, result.thread, message)
    }
    return { escalation: result.escalation }
  }

  /** @param {any} m */
  async function triaged(m) {
    const { op: _op, id: _id, ...triage } = m
    const req = requestOf(m.request)
    const result = threads.onTriage(store, triage)
    if (result.verdict === 'ask') {
      const { approvers } = await getRouting()
      await postQuietly(req.channel, req.thread, requestMessage.triaged({ ...m, approvers }))
    } else if (result.verdict === 'deny') {
      await postQuietly(req.channel, req.thread, requestMessage.denied({ denial: result.denial, reason: m.reason }))
    }
    return {}
  }

  /** @param {any} m @returns {Promise<{ work: any }>} */
  async function next(m) {
    const { repo } = liveSession(m.session)
    return { work: threads.nextWork(store, { session: m.session, repo, limit: (await getRouting()).parallel }) }
  }

  /** @type {Record<string, (m: any, conn: import('node:net').Socket) => Promise<Record<string, unknown>> | Record<string, unknown>>} */
  const ops = {
    hello(m, conn) {
      if (m.protocol !== PROTOCOL) {
        log('session.version_refused', { session: m.session, protocol: m.protocol })
        if (!sessions.size) setImmediate(() => void (sessions.size || restartSelf('protocol')))
        throw new OpError('version', `daemon speaks protocol ${PROTOCOL}, client speaks ${m.protocol}`)
      }
      if (m.routing) helloRouting = { channels: m.routing.channels ?? {}, owner: m.routing.owner ?? '', allow: m.routing.allow ?? [], approvers: m.routing.approvers ?? [], parallel: m.routing.parallel }
      sessions.set(m.session, { repo: m.repo, pid: m.pid, lastSeen: now(), role: roleOf(m.role) ?? 'client', conn })
      idleSince = null
      threads.register(store, { session: m.session, repo: m.repo, pid: m.pid })
      log('session.register', { session: m.session, repo: m.repo, pid: m.pid, role: sessions.get(m.session)?.role })
      setImmediate(() => pushWaitingPosts(m.session))
      return { daemon: code.greet(m.version) }
    },
    role(m) {
      const role = roleOf(m.role)
      if (!role) throw new OpError('bad-role', `role must be standby or client, not ${m.role}`)
      const s = liveSession(m.session)
      const was = s.role
      s.role = role
      log('session.role', { session: m.session, role })
      if (was !== 'standby') setImmediate(() => pushWaitingPosts(m.session))
      return { role }
    },
    async alert(m) {
      liveSession(m.session)
      if (now() - lastAlertAt < ALERT_INTERVAL_MS) return { posted: false }
      const channel = await ownerDm()
      if (!channel) throw new OpError('no-owner', 'no owner DM: routing.owner is empty')
      lastAlertAt = now()
      await postMessage(channel, undefined, m.text)
      return { posted: true }
    },
    heartbeat(m) {
      liveSession(m.session).lastSeen = now()
      return {}
    },
    bye(m) {
      liveSession(m.session)
      threads.deregister(store, { session: m.session })
      dropSession(m.session)
      log('session.deregister', { session: m.session })
      return {}
    },
    next,
    request: (m) => ({ request: requestOf(m.id) ?? null }),
    triaged,
    async reply(m) {
      const posted = await deliver(m.channel, m.thread, m.text, m.attachment)
      return 'ts' in posted ? { ts: posted.ts } : { file: posted.file }
    },
    async post(m) {
      const channel = m.to === 'dm' ? await ownerDm() : m.to
      if (!channel) throw new OpError('no-owner', 'no owner DM: routing.owner is empty')
      if (m.to === 'dm' && m.since) {
        await ensurePeriodThread(m.since, channel, m.period === 'standby' ? 'standby' : undefined, sessions.get(m.session)?.repo)
        const period = threads.periodThread(store, { since: m.since })
        if (m.start) return { channel: period.channel, thread: period.thread }
        if (m.report) return postReport(period, m.report)
        return deliver(period.channel, period.thread, m.text, m.attachment)
      }
      return deliver(channel, undefined, m.text, m.attachment)
    },
    escalate,
    grant(m) {
      liveSession(m.session)
      const { granted } = threads.useGrant(store, { session: m.session, agentId: m.agentId, tool: m.tool, inputKey: threads.inputKey(m.input) })
      return { granted }
    },
    async done(m) {
      liveSession(m.session)
      threads.finish(store, { session: m.session, request: m.request, summary: m.summary, outcome: m.outcome, waitsFor: m.waitsFor })
      const req = requestOf(m.request)
      await postQuietly(req?.channel, req?.thread, m.outcome === 'deferred' ? { text: threads.waitNote(requestOf(m.waitsFor), m.waitsFor) } : requestMessage.done(m))
      return {}
    },
  }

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
      dropSession(id)
      log('session.dead', { session: id })
    }
    for (const r of threads.expire(store, now()).expired) {
      log('request.expired', { request: r.request })
      void postQuietly(r.channel, r.thread, requestMessage.expired())
    }
    if (idleSince !== null && now() - idleSince >= idleExitMs) {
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
  for (const r of recovered.reverted) void postQuietly(r.channel, r.thread, requestMessage.restarted())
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
