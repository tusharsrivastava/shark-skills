// @ts-check
/** The sessions of the daemon and the ops that a session sends on the socket. */
import { OpError } from './daemon-shared.mjs'
import { awayReportMessage, escalationMessage, periodRootMessage, requestMessage } from './format.mjs'

export const PROTOCOL = 1
export const ALERT_INTERVAL_MS = 3_600_000

/**
 * @typedef {import('./daemon-shared.mjs').Routing} Routing
 * @typedef {import('./daemon-shared.mjs').Role} Role
 * @typedef {import('./daemon-shared.mjs').Session} Session
 * @typedef {{ routing: Routing, idleSince: number | null }} DaemonState
 */

/** @param {unknown} role @returns {Role | undefined} The role, or undefined when `role` is neither value. */
const roleOf = (role) => (role === 'standby' || role === 'client' ? role : undefined)

/**
 * Makes the session registry functions of one daemon.
 *
 * @param {object} ctx
 * @param {Map<string, Session>} ctx.sessions - The registered sessions.
 * @param {DaemonState} ctx.state - The shared state. `idleSince` is set when the last session goes.
 * @param {() => number} ctx.now - The clock in milliseconds.
 * @param {any} ctx.threads - The thread service module.
 * @param {any} ctx.store - The thread store.
 * @param {(event: string, fields?: Record<string, unknown>) => void} ctx.log - The daemon log.
 * @returns `pushTo`, `sessionOfRepo`, `standbyOfRepo`, `pushWaitingPosts`, `liveSession`, `dropSession` and `requestOf`.
 */
export function createSessions({ sessions, state, now, threads, store, log }) {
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

  /** @param {string} sessionId */
  function liveSession(sessionId) {
    const s = sessions.get(sessionId)
    if (!s) throw new OpError('unknown-session', `session ${sessionId} is not registered`)
    return s
  }

  /** @param {string} sessionId */
  function dropSession(sessionId) {
    sessions.delete(sessionId)
    if (!sessions.size) state.idleSince = now()
  }

  /** @param {string} id */
  const requestOf = (id) => threads.fold(store).requests?.[id]

  return { pushTo, sessionOfRepo, standbyOfRepo, pushWaitingPosts, liveSession, dropSession, requestOf }
}

/**
 * Makes the socket ops of one daemon.
 *
 * @param {object} ctx
 * @param {Map<string, Session>} ctx.sessions - The registered sessions.
 * @param {DaemonState} ctx.state - The shared state. `hello` sets the routing and ends the idle time.
 * @param {() => number} ctx.now - The clock in milliseconds.
 * @param {any} ctx.threads - The thread service module.
 * @param {any} ctx.store - The thread store.
 * @param {(event: string, fields?: Record<string, unknown>) => void} ctx.log - The daemon log.
 * @param {{ greet: (version: string | undefined) => string }} ctx.code - The code watch of the daemon.
 * @param {() => Promise<Routing> | Routing} ctx.getRouting - The current routing.
 * @param {ReturnType<typeof import('./slack-out.mjs').createSlackOut>} ctx.out - The Slack output.
 * @param {ReturnType<typeof createSessions>} ctx.live - The session registry functions.
 * @param {(why: 'protocol') => Promise<void>} ctx.restartSelf - Replaces the daemon with a fresh process.
 * @returns The op table: one handler for each op name.
 */
export function createOps({ sessions, state, now, threads, store, log, code, getRouting, out, live, restartSelf }) {
  const { postMessage, postWithAttachment, deliver, postQuietly, ownerDm } = out
  const { pushWaitingPosts, liveSession, dropSession, requestOf } = live
  let lastAlertAt = -Infinity

  /** @param {string | undefined} since @param {string | undefined} channel @param {'standby' | undefined} [period] @param {string} [repo] */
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
      if (m.routing) state.routing = { channels: m.routing.channels ?? {}, owner: m.routing.owner ?? '', allow: m.routing.allow ?? [], approvers: m.routing.approvers ?? [], parallel: m.routing.parallel }
      sessions.set(m.session, { repo: m.repo, pid: m.pid, lastSeen: now(), role: roleOf(m.role) ?? 'client', conn })
      state.idleSince = null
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
  return ops
}
