#!/usr/bin/env node
// @ts-check
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { pluginVersion } from './code-watch.mjs'
import { PROTOCOL, TEXT_MAX, slackHome } from './daemon.mjs'

export const HEARTBEAT_MS = 30_000
export const DAEMON_WAIT_MS = 10_000
export const REQUEST_TIMEOUT_MS = 20_000
const DAEMON_POLL_MS = 100
const CUT_MARK = '(cut)'

const INSTRUCTIONS = [
  'Messages from Slack arrive as <channel source="shark-slack" kind="post|approved|reply" ...>.',
  'The shark-overdrive mod handles each one before you read it. Never act on a raw Slack post.',
  'Tools: reply, post, triaged, request, escalate, grant, done, alert, role.',
].join(' ')

const TEXT = { type: 'string' }
const OBJECT = { type: 'object' }
const tool = (name, description, properties, required) => ({ name, description, inputSchema: { type: 'object', properties, required } })

export const TOOLS = [
  tool('reply', 'Post a reply in a Slack thread. With attachment, the daemon uploads that text as a file into the thread.', { channel: TEXT, thread: TEXT, text: TEXT, attachment: TEXT }, ['channel', 'thread', 'text']),
  tool('post', 'Post a message to the owner DM (to: "dm") or to a channel ID. With to "dm" and since, it goes into the DM thread of that period ("standby" in period names it a standby period, else an away period). With attachment, the daemon uploads that text as a file into the thread. With report (the JSON of away.mjs off --json) and since, the daemon posts the away report as blocks and its digest as a file. With start and since, it posts only the root of that period thread, one time.', { to: TEXT, since: TEXT, period: TEXT, text: TEXT, attachment: TEXT, report: OBJECT, start: { type: 'boolean' } }, ['to', 'text']),
  tool(
    'triaged',
    'Store the triage of a post; the daemon posts the thread reply.',
    { request: TEXT, kind: TEXT, related: { type: 'boolean' }, safe: { type: 'boolean' }, estimate: TEXT, reason: TEXT, name: TEXT, verdict: TEXT },
    ['request', 'kind', 'verdict'],
  ),
  tool('request', 'Read one request with its state, triage, approver and notes.', { id: TEXT }, ['id']),
  tool(
    'escalate',
    'Send a call to the owner in Slack. Gives { escalation }.',
    { agentId: TEXT, kind: TEXT, tool: TEXT, input: OBJECT, reason: TEXT, request: TEXT, since: TEXT },
    ['tool', 'input', 'reason'],
  ),
  tool('grant', 'Ask whether the owner allowed this same call one time. Gives { granted }.', { agentId: TEXT, tool: TEXT, input: OBJECT }, ['tool', 'input']),
  tool('done', 'Report a request as done in its thread. With outcome "deferred" and waitsFor (the ID of another open request), the request goes back to the queue and waits for that request to finish.', { request: TEXT, summary: TEXT, outcome: TEXT, waitsFor: TEXT }, ['request', 'summary']),
  tool('alert', 'Send one alert to the owner DM, at most one for each hour.', { text: TEXT }, ['text']),
  tool('role', 'Set the role of this session: "standby" receives the team posts of its repository, "client" does not.', { role: TEXT }, ['role']),
]

/** The `request` op names the request in `id`, so the daemon answers with that value as the message id. */
const answersUnderRequestId = (op) => op === 'request'

const splitList = (text) => text.split(',').map((part) => part.trim()).filter((part) => part !== '')
const isUnresolved = (value) => value === undefined || value.startsWith('${')

/**
 * Reads the Slack routing of this session.
 *
 * @param {NodeJS.ProcessEnv} env - The environment of the server. `SLACK_ENABLED`, `SLACK_OWNER`, `SLACK_CHANNELS`, `SLACK_ALLOW`, `SLACK_APPROVERS` and `SLACK_PARALLEL` come from the plugin settings.
 * @param {string} home - The Slack data folder. Its `routing.json` is the fallback when the environment holds no resolved settings.
 * @returns `{ enabled, owner, channels, allow, approvers, parallel? }`; `channels` maps a channel ID or `dm` to a repository path.
 */
export function readRouting(env, home) {
  const empty = { enabled: false, owner: '', channels: {}, allow: [], approvers: [] }
  if (!isUnresolved(env.SLACK_ENABLED)) {
    const channels = Object.fromEntries(splitList(env.SLACK_CHANNELS ?? '').map((pair) => pair.split(/=(.*)/s)).filter(([key, repo]) => key && repo))
    const parallel = isUnresolved(env.SLACK_PARALLEL) || env.SLACK_PARALLEL.trim() === '' ? undefined : Number(env.SLACK_PARALLEL)
    return { enabled: env.SLACK_ENABLED === 'true', owner: isUnresolved(env.SLACK_OWNER) ? '' : env.SLACK_OWNER.trim(), channels, allow: splitList(env.SLACK_ALLOW ?? ''), approvers: splitList(env.SLACK_APPROVERS ?? ''), ...(parallel === undefined ? {} : { parallel }) }
  }
  try {
    return { ...empty, ...JSON.parse(readFileSync(join(home, 'routing.json'), 'utf8')) }
  } catch {
    return empty
  }
}

/**
 * Picks the repository path that the daemon routes this session by.
 *
 * @param {string} cwd - The working folder of the session.
 * @param {Record<string, string>} channels - The channel map of the routing.
 * @returns The longest mapped path that holds `cwd`, else `cwd`.
 */
export function repoFor(cwd, channels) {
  const holds = (repo) => cwd === repo || cwd.startsWith(`${repo}/`)
  return Object.values(channels).filter(holds).sort((a, b) => b.length - a.length)[0] ?? cwd
}

const cutText = (text) => (text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX - CUT_MARK.length)}${CUT_MARK}`)

const compact = (meta) => Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined && value !== null && value !== ''))

/**
 * Turns one daemon push into the params of a channel notification.
 *
 * @param {any} push - The push of the daemon: `{ push: "post" | "approved" | "reply", ... }`.
 * @returns `{ content, meta }` with identifier keys only, or null for a push that holds nothing for the model.
 */
export function toNotification(push) {
  const holder = { request: push.request ?? (push.target === 'request' ? push.id : undefined), escalation: push.escalation ?? (push.target === 'escalation' ? push.id : undefined) }
  if (push.push === 'post') return { content: cutText(String(push.text ?? '')), meta: compact({ kind: 'post', request: push.request, channel: push.channel, user: push.user, thread: push.thread }) }
  if (push.push === 'approved') return { content: `Request ${push.request} was approved.`, meta: compact({ kind: 'approved', request: push.request, channel: push.channel, user: push.user, thread: push.thread }) }
  if (push.push === 'reply') {
    return { content: cutText(String(push.text ?? '')), meta: compact({ kind: 'reply', ...holder, channel: push.channel, user: push.user, thread: push.thread }) }
  }
  return null
}

/** @param {any} work The `work` of the daemon `next` op. */
function workNotifications(work) {
  if (!work) return []
  const request = work.request
  const holder = work.target === 'request' ? { request: work.id } : { escalation: work.id, request: work.request?.id }
  const replies = (work.replies ?? []).map((reply) => ({ content: cutText(String(reply.text ?? '')), meta: compact({ kind: 'reply', ...holder, channel: work.escalation?.channel ?? request?.channel, user: reply.user, thread: work.escalation?.thread ?? request?.thread }) }))
  const start = work.target === 'request' && work.why !== 'reply' ? [toNotification({ push: 'approved', request: work.id, channel: request?.channel, user: request?.approver, thread: request?.thread })] : []
  return [...start, ...replies]
}

/**
 * Runs the channel server of one session: JSON-RPC over `input` and `output`, a thin client of the daemon.
 *
 * @param {object} options
 * @param {import('node:stream').Readable} options.input - The stdin of the MCP server.
 * @param {import('node:stream').Writable} options.output - The stdout of the MCP server.
 * @param {NodeJS.ProcessEnv} [options.env] - The environment.
 * @param {string} [options.cwd] - The working folder of the session.
 * @param {number} [options.heartbeatMs] - The heartbeat period. Default 30 s.
 * @param {number} [options.daemonWaitMs] - How long to wait for a daemon that starts. Default 10 s.
 * @returns `{ stop, sessionId, ready }`; `ready` resolves after the first connect try; `stop` sends `bye` and closes.
 */
export function serveChannel({ input, output, env = process.env, cwd = process.cwd(), heartbeatMs = HEARTBEAT_MS, daemonWaitMs = DAEMON_WAIT_MS }) {
  const home = slackHome(env)
  const sock = join(home, 'daemon.sock')
  const sessionId = `S-${process.pid}-${randomBytes(3).toString('hex')}`
  /** @type {{ conn: import('node:net').Socket, pending: Map<number, any>, seq: number } | null} */
  let link = null
  let stopped = false
  let connecting = null
  let lastError = 'not connected'
  let role = 'client'
  let reconnectedAt = 0

  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const notify = (params) => send({ method: 'notifications/claude/channel', params })
  const pushAll = (list) => list.filter(Boolean).forEach(notify)

  function startDaemon() {
    const script = env.SHARK_SLACK_DAEMON || join(dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')
    spawn(process.execPath, [script], { detached: true, stdio: ['ignore', 'ignore', 'inherit'], env }).unref()
  }

  const tryConnect = () =>
    new Promise((done) => {
      const conn = connect(sock)
      conn.once('connect', () => done(conn))
      conn.once('error', () => done(null))
    })

  async function connectOrStart() {
    const first = await tryConnect()
    if (first) return first
    startDaemon()
    const deadline = Date.now() + daemonWaitMs
    while (Date.now() < deadline && !stopped) {
      await new Promise((r) => setTimeout(r, DAEMON_POLL_MS))
      const conn = await tryConnect()
      if (conn) return conn
    }
    return null
  }

  function attach(conn) {
    const state = { conn, pending: new Map(), seq: 0 }
    let buffer = ''
    conn.setEncoding('utf8')
    conn.on('data', (chunk) => {
      buffer += chunk
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message.push) pushAll([toNotification(message)])
        else state.pending.get(message.id)?.(message)
      }
    })
    const lost = () => {
      for (const settle of state.pending.values()) settle({ ok: false, error: 'daemon-down', message: 'the daemon closed the socket' })
      if (link !== state) return
      link = null
      reconnectOnce()
    }
    conn.on('close', lost)
    conn.on('error', lost)
    return state
  }

  /** @returns {Promise<any>} The daemon answer: `{ ok, ... }`. */
  function ask(op, args) {
    const target = link
    if (!target) return Promise.resolve({ ok: false, error: 'daemon-down', message: lastError })
    const id = answersUnderRequestId(op) ? args.id : ++target.seq
    return new Promise((settle) => {
      const timer = setTimeout(() => (target.pending.delete(id), settle({ ok: false, error: 'timeout', message: `${op} did not answer` })), REQUEST_TIMEOUT_MS)
      target.pending.set(id, (answer) => (clearTimeout(timer), target.pending.delete(id), settle(answer)))
      target.conn.write(`${JSON.stringify({ id, op, ...args })}\n`)
    })
  }

  async function register() {
    const routing = readRouting(env, home)
    if (!routing.enabled) {
      lastError = 'slack is off'
      return
    }
    const conn = await connectOrStart()
    if (!conn) {
      lastError = `the daemon did not answer on ${sock}`
      return
    }
    link = attach(conn)
    const hello = await ask('hello', { protocol: PROTOCOL, session: sessionId, repo: repoFor(cwd, routing.channels), pid: process.pid, role, version: env.SHARK_SLACK_DAEMON ? undefined : pluginVersion(), routing: { owner: routing.owner, channels: routing.channels, allow: routing.allow, approvers: routing.approvers, parallel: routing.parallel } })
    if (!hello.ok) {
      lastError = `hello refused: ${hello.error}`
      conn.destroy()
      link = null
      return
    }
    await pickNextWork()
  }

  async function pickNextWork() {
    const answer = await ask('next', { session: sessionId })
    if (answer.ok) pushAll(workNotifications(answer.work))
  }

  /** Drops the link when the daemon no longer knows this session, so that the next beat registers it again. */
  function dropForgottenLink(answer) {
    if (answer.ok || answer.error !== 'unknown-session' || !link) return
    link.conn.destroy()
    link = null
  }

  /** Registers again at once after a lost link, at most one time in each heartbeat period; the beats do the rest. */
  function reconnectOnce() {
    if (Date.now() - reconnectedAt < heartbeatMs) return
    reconnectedAt = Date.now()
    void ensureLink()
  }

  function ensureLink() {
    if (link || stopped) return Promise.resolve()
    connecting ??= register().finally(() => (connecting = null))
    return connecting
  }

  const heartbeat = setInterval(() => {
    if (link) void ask('heartbeat', { session: sessionId }).then(dropForgottenLink)
    else void ensureLink()
  }, heartbeatMs)
  heartbeat.unref?.()

  const content = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
  const failure = (error, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error, message }) }] })

  async function callTool(name, args) {
    if (!TOOLS.some((t) => t.name === name)) return failure('unknown-tool', `unknown tool ${name}`)
    await ensureLink()
    if (!link) return failure('daemon-down', lastError)
    const text = typeof args.text === 'string' ? { text: cutText(args.text) } : {}
    const { session: _ignored, ...rest } = args
    const answer = await ask(name, { ...rest, ...text, session: sessionId })
    if (!answer.ok) return failure(answer.error, answer.message)
    const { id: _id, ok: _ok, ...result } = answer
    if (name === 'done') void pickNextWork()
    if (name === 'role') role = args.role
    return content(result)
  }

  const methods = {
    initialize: (params) => ({
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { experimental: { 'claude/channel': {} }, tools: {} },
      serverInfo: { name: 'shark-slack', version: '0.1.0' },
      instructions: INSTRUCTIONS,
    }),
    'tools/list': () => ({ tools: TOOLS }),
    'tools/call': (params) => callTool(params?.name, params?.arguments ?? {}),
    ping: () => ({}),
  }

  async function onLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.method === 'notifications/initialized') return void ensureLink()
    if (message.id === undefined || !message.method) return
    const handler = methods[message.method]
    if (!handler) return send({ id: message.id, error: { code: -32601, message: `unknown method ${message.method}` } })
    send({ id: message.id, result: await handler(message.params) })
  }

  async function stop() {
    if (stopped) return
    stopped = true
    clearInterval(heartbeat)
    const last = link
    if (last) {
      await ask('bye', { session: sessionId })
      last.conn.destroy()
      link = null
    }
  }

  const lines = createInterface({ input })
  lines.on('line', (line) => void onLine(line))
  input.once('end', () => void stop())
  return { stop, sessionId, ready: () => ensureLink() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && existsSync(process.argv[1])) {
  const server = serveChannel({ input: process.stdin, output: process.stdout })
  const leave = () => void server.stop().then(() => process.exit(0))
  process.once('SIGTERM', leave)
  process.once('SIGINT', leave)
  process.stdin.once('end', () => setTimeout(() => process.exit(0), 500).unref())
}
