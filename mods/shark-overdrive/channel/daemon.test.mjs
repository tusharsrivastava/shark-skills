// @ts-check
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { HEARTBEAT_DEAD_MS, IDLE_EXIT_MS, NO_WORKER_NOTICE, PROTOCOL, startDaemon } from './daemon.mjs'
import { APP_TOKEN, BOT_TOKEN, startFakeSlack } from './testing/fake-slack.mjs'
import * as threads from './threads.mjs'

const ROUTING = { channels: { C1: '/repo/one', dm: '/repo/one' }, owner: 'UOWNER', allow: ['UOWNER'], approvers: ['U1', 'U2'] }
/** @type {Array<() => Promise<void> | void>} */
let cleanups = []
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn()
  cleanups = []
})

/** @param {() => boolean} check @param {string} what */
async function until(check, what) {
  const end = Date.now() + 3000
  while (!check()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

/** One daemon on a temp home, a fake Slack, a manual clock. */
async function harness(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'slack-daemon-'))
  const slack = await startFakeSlack()
  const clock = { t: 1_000_000, slept: 0 }
  const exits = { exit: 0, restart: 0 }
  const daemon = await startDaemon({
    home,
    slackBase: slack.base,
    readToken: async (kind) => (kind === 'bot' ? BOT_TOKEN : APP_TOKEN),
    getRouting: () => ROUTING,
    WebSocketImpl: slack.WebSocket,
    threads,
    now: () => clock.t,
    monotonic: () => clock.t - clock.slept,
    sweepMs: 3_600_000,
    reconnectMs: 5,
    onExit: () => void exits.exit++,
    restart: () => void exits.restart++,
    ...extra,
  })
  cleanups.push(async () => {
    await daemon.stop().catch(() => {})
    slack.close()
    rmSync(home, { recursive: true, force: true })
  })
  await daemon.ready
  return { home, slack, clock, exits, daemon }
}

/** @param {string} sock */
async function client(sock) {
  const socket = connect(sock)
  await new Promise((r) => socket.once('connect', () => r(undefined)))
  /** @type {any[]} */
  const replies = []
  /** @type {any[]} */
  const pushes = []
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    for (const line of buffer.split('\n').slice(0, -1)) (JSON.parse(line).push ? pushes : replies).push(JSON.parse(line))
    buffer = buffer.slice(buffer.lastIndexOf('\n') + 1)
  })
  cleanups.push(() => void socket.destroy())
  let n = 0
  return {
    pushes,
    /** @param {string} op @param {Record<string, unknown>} [args] */
    async call(op, args = {}) {
      const id = ++n
      socket.write(`${JSON.stringify({ id, op, ...args })}\n`)
      await until(() => replies.some((r) => r.id === id), `reply to ${op}`)
      return replies.find((r) => r.id === id)
    },
    raw: (/** @type {string} */ text) => socket.write(text),
  }
}

/** @param {Awaited<ReturnType<typeof harness>>} h @param {string} session @param {string} [repo] @param {'standby' | 'client'} [role] */
async function session(h, session, repo = '/repo/one', role = 'standby') {
  const c = await client(h.daemon.sock)
  const hello = await c.call('hello', { protocol: PROTOCOL, session, repo, pid: 1, role })
  assert.equal(hello.ok, true)
  return c
}

/** Posts in C1, waits for the push, triages as `ask`; returns the request ID. */
async function triagedPost(h, c, ts, text = 'bug') {
  const seen = c.pushes.length
  h.slack.message({ channel: 'C1', user: 'U9', text, ts })
  await until(() => c.pushes.length === seen + 1, 'post push')
  const { request } = c.pushes.at(-1)
  assert.equal((await c.call('triaged', { request, kind: 'bug', related: true, safe: true, estimate: '<1h', reason: 'ok', verdict: 'ask' })).ok, true)
  return request
}

let tsCounter = 0
const nextTs = () => `1700000000.${String(++tsCounter).padStart(6, '0')}`

test('daemon folder is 0700 and the socket is 0600', async () => {
  const h = await harness()
  assert.equal(statSync(h.home).mode & 0o777, 0o700)
  assert.equal(statSync(h.daemon.sock).mode & 0o777, 0o600)
})

test('daemon connects with both tokens and acknowledges each envelope', async () => {
  const h = await harness()
  h.slack.message({ channel: 'C1', user: 'U9', text: 'hi', ts: nextTs() })
  await until(() => h.slack.acks.length >= 1, 'acks')
  assert.match(h.slack.acks[0], /^env-/)
  const auths = new Set(h.slack.calls.map((c) => c.auth))
  assert.ok(auths.has(`Bearer ${BOT_TOKEN}`) && auths.has(`Bearer ${APP_TOKEN}`))
  assert.ok(h.slack.calls.find((c) => c.method === 'apps.connections.open')?.auth === `Bearer ${APP_TOKEN}`)
})

test('G1 G2 slack events from other channels, bots, edits and the app itself are dropped', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  h.slack.message({ channel: 'C9', user: 'U9', text: 'other channel', ts: nextTs() })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'a bot', bot_id: 'B1', ts: nextTs() })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'an edit', subtype: 'message_changed', ts: nextTs() })
  h.slack.message({ channel: 'C1', user: 'UBOT', text: 'own message', ts: nextTs() })
  h.slack.message({ channel: 'D1', channel_type: 'im', user: 'UOTHER', text: 'dm from a stranger', ts: nextTs() })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'real post', ts: nextTs() })
  await until(() => c.pushes.length > 0, 'push')
  assert.equal(c.pushes.length, 1)
  assert.equal(c.pushes[0].text, 'real post')
})

test('a new post is pushed to one session of the channel repository', async () => {
  const h = await harness()
  const mine = await session(h, 's1', '/repo/one')
  const other = await session(h, 's2', '/repo/two')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'export gives 500', ts: '1700000001.000001' })
  await until(() => mine.pushes.length === 1, 'push')
  assert.deepEqual([mine.pushes[0].push, mine.pushes[0].thread, mine.pushes[0].user], ['post', '1700000001.000001', 'U9'])
  assert.equal(other.pushes.length, 0)
})

test('R5 a post goes only to a standby session; a client session gets none, and the post waits in the store', async () => {
  const h = await harness()
  const client1 = await session(h, 's1', '/repo/one', 'client')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'nobody on standby', ts: '1700000003.000001' })
  await until(() => Object.keys(threads.fold(h.daemon.store).requests).length === 1, 'post stored')
  assert.equal(client1.pushes.length, 0)
  assert.equal(Object.values(threads.fold(h.daemon.store).requests)[0].state, 'new')
})

test('R5 the role op moves a session to standby and back; a bad role is refused', async () => {
  const h = await harness()
  const c = await session(h, 's1', '/repo/one', 'client')
  assert.equal((await c.call('role', { session: 's1', role: 'standby' })).ok, true)
  h.slack.message({ channel: 'C1', user: 'U9', text: 'now standby', ts: '1700000004.000001' })
  await until(() => c.pushes.length === 1, 'post after role standby')
  assert.equal((await c.call('role', { session: 's1', role: 'client' })).ok, true)
  h.slack.message({ channel: 'C1', user: 'U9', text: 'client again', ts: '1700000005.000001' })
  await until(() => Object.keys(threads.fold(h.daemon.store).requests).length === 2, 'second post stored')
  assert.equal(c.pushes.length, 1)
  const bad = await c.call('role', { session: 's1', role: 'boss' })
  assert.deepEqual([bad.ok, bad.error], [false, 'bad-role'])
})

test('R5 a hello with no role is a client; escalation replies still reach a client session', async () => {
  const h = await harness()
  const c = await client(h.daemon.sock)
  assert.equal((await c.call('hello', { protocol: PROTOCOL, session: 'a', repo: '/repo/one', pid: 1 })).ok, true)
  await c.call('escalate', { session: 'a', kind: 'question', tool: 'AskUserQuestion', input: { q: 1 }, reason: 'The agent asks: Which store?', since: 'T0' })
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => c.pushes.length === 1, 'reply push to a client')
  assert.equal(c.pushes[0].kind, 'direction')
})

/** @param {Awaited<ReturnType<typeof harness>>} h @param {number} count */
const storedPosts = (h, count) => until(() => Object.keys(threads.fold(h.daemon.store).requests).length === count, `${count} posts stored`)

// Decision D-20261211-48ae: a post that came while no session of the repository was standby is not lost.
test('D-20261211-48ae a session that becomes standby gets the untriaged posts of its repository, oldest first', async () => {
  const h = await harness()
  const c = await session(h, 's1', '/repo/one', 'client')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'first', ts: '1700000006.000001' })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'second', ts: '1700000006.000002' })
  await storedPosts(h, 2)
  assert.equal(c.pushes.length, 0)
  assert.equal((await c.call('role', { session: 's1', role: 'standby' })).ok, true)
  await until(() => c.pushes.length === 2, 'waiting posts pushed')
  assert.deepEqual(c.pushes.map((p) => [p.push, p.text, p.thread, p.user]), [['post', 'first', '1700000006.000001', 'U9'], ['post', 'second', '1700000006.000002', 'U9']])
  assert.ok(c.pushes.every((p) => typeof p.request === 'string'))
})

test('D-20261211-48ae a hello as standby gets the posts that came while no session was registered', async () => {
  const h = await harness()
  h.slack.message({ channel: 'C1', user: 'U9', text: 'nobody here', ts: '1700000007.000001' })
  await storedPosts(h, 1)
  const c = await session(h, 's1')
  await until(() => c.pushes.length === 1, 'waiting post pushed')
  assert.equal(c.pushes[0].text, 'nobody here')
})

test('D-20261211-48ae a second standby session gets no waiting post that the first one has', async () => {
  const h = await harness()
  h.slack.message({ channel: 'C1', user: 'U9', text: 'once', ts: '1700000008.000001' })
  await storedPosts(h, 1)
  const first = await session(h, 's1')
  await until(() => first.pushes.length === 1, 'first standby gets the post')
  const second = await session(h, 's2')
  await second.call('role', { session: 's2', role: 'standby' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(second.pushes.length, 0)
})

test('D-20261211-48ae triaged and expired posts are not pushed when a session becomes standby', async () => {
  const h = await harness()
  const c = await session(h, 's1', '/repo/one', 'client')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'triaged', ts: '1700000009.000001' })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'expired', ts: '1700000009.000002' })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'waiting', ts: '1700000009.000003' })
  await storedPosts(h, 3)
  const byText = Object.fromEntries(Object.values(threads.fold(h.daemon.store).requests).map((r) => [r.text, r.id]))
  threads.onTriage(h.daemon.store, { request: byText.triaged, kind: 'bug', related: true, safe: true, estimate: '<1h', reason: 'ok', verdict: 'ask' })
  threads.record(h.daemon.store, { type: 'expired', request: byText.expired })
  await c.call('role', { session: 's1', role: 'standby' })
  await until(() => c.pushes.length === 1, 'waiting post pushed')
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(c.pushes.map((p) => p.text), ['waiting'])
})

test('triage ask posts kind, estimate and approvers; deny posts the label', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'bug', ts: '1700000002.000001' })
  await until(() => c.pushes.length === 1, 'post push')
  const { request } = c.pushes[0]
  await c.call('triaged', { request, kind: 'bug', related: true, safe: true, estimate: '<1h', reason: 'clear', verdict: 'ask' })
  assert.match(h.slack.posts[0].text, /bug, estimate <1h\. clear\nReply "approved" \(approvers: <@U1>, <@U2>\)\./)
  assert.equal(h.slack.posts[0].thread_ts, '1700000002.000001')
  await c.call('triaged', { request, kind: 'feature', reason: 'too big', verdict: 'deny' })
  assert.equal(h.slack.posts[1].text, 'Denied: new feature request. too big')
  await c.call('triaged', { request, kind: 'unrelated', reason: 'lunch', verdict: 'ignore' })
  assert.equal(h.slack.posts.length, 2)
})

test('approval by an approver is pushed; by anyone else is refused in the thread', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  await triagedPost(h, c, '1700000003.000001')
  const posted = h.slack.posts.length
  h.slack.message({ channel: 'C1', user: 'U9', text: '<@UBOT> approved', thread_ts: '1700000003.000001', ts: nextTs() })
  await until(() => h.slack.posts.length === posted + 1, 'refusal')
  assert.equal(h.slack.posts[posted].text, 'Only an approver can approve.')
  h.slack.message({ channel: 'C1', user: 'U1', text: '<@UBOT> approved keep the API', thread_ts: '1700000003.000001', ts: nextTs() })
  await until(() => c.pushes.length === 2, 'approved push')
  assert.deepEqual([c.pushes[1].push, c.pushes[1].notes], ['approved', 'keep the API'])
  assert.equal(h.slack.posts[posted + 1].text, 'Approved by <@U1>. Working.')
})

test('B34 socket cannot approve: approval ops are refused and the request keeps waiting', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  const request = await triagedPost(h, c, '1700000009.000001')
  for (const op of ['approve', 'approved', 'yes', 'allow']) {
    const res = await c.call(op, { request, user: 'U1' })
    assert.deepEqual([res.ok, res.error], [false, 'forbidden'])
  }
  assert.equal(threads.fold(h.daemon.store).requests[request].state, 'triaged-wait')
  assert.equal((await c.call('frobnicate')).error, 'unknown-op')
})

test('B33 version mismatch is refused and an empty daemon restarts itself', async () => {
  const h = await harness()
  const c = await client(h.daemon.sock)
  const res = await c.call('hello', { protocol: PROTOCOL + 1, session: 'old', repo: '/r', pid: 1 })
  assert.deepEqual([res.ok, res.error], [false, 'version'])
  await until(() => h.exits.exit === 1, 'self restart')
  assert.equal(h.exits.restart, 1)
  assert.equal(existsSync(h.daemon.sock), false)
})

test('B33 version mismatch does not restart a daemon that has a session', async () => {
  const h = await harness()
  await session(h, 's1')
  const c = await client(h.daemon.sock)
  const res = await c.call('hello', { protocol: 99, session: 'old', repo: '/r', pid: 1 })
  assert.equal(res.error, 'version')
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(h.exits.restart, 0)
})

test('B29 one claim per request, the second session gets nothing', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const b = await session(h, 'b')
  const request = await triagedPost(h, a, '1700000004.000001')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000004.000001', ts: nextTs() })
  await until(() => a.pushes.length === 2, 'approved')
  const second = await b.call('next', { session: 'b' })
  assert.equal(threads.fold(h.daemon.store).requests[request].claimedBy, 'a')
  assert.equal(second.work, null)
})

test('B23 an approval pushed to a connected session is claimed, so done works', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const request = await triagedPost(h, a, '1700000007.000001')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000007.000001', ts: nextTs() })
  await until(() => a.pushes.length === 2, 'approved')
  assert.equal(a.pushes.at(-1).push, 'approved')
  assert.equal(threads.fold(h.daemon.store).requests[request].claimedBy, 'a')
  assert.equal((await a.call('done', { session: 'a', request, summary: 'fixed' })).ok, true)
})

test('B24 an approval for a session at its limit waits, and next gives it after a done', async () => {
  const h = await harness({ getRouting: () => ({ ...ROUTING, parallel: 1 }) })
  const a = await session(h, 'a')
  const first = await triagedPost(h, a, '1700000008.000001')
  const second = await triagedPost(h, a, '1700000008.000002')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000008.000001', ts: nextTs() })
  await until(() => a.pushes.length === 3, 'first approved')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000008.000002', ts: nextTs() })
  await until(() => h.slack.posts.filter((p) => p.text.startsWith('Approved by')).length === 2, 'second approved')
  assert.equal(a.pushes.length, 3)
  const state = threads.fold(h.daemon.store).requests
  assert.deepEqual([state[second].state, state[second].claimedBy], ['approved', null])
  assert.equal((await a.call('done', { session: 'a', request: first, summary: 'ok' })).ok, true)
  assert.equal((await a.call('next', { session: 'a' })).work.id, second)
})

test('B24 with the default limit of 2 a second approval is pushed and claimed', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await triagedPost(h, a, '1700000009.000001')
  const second = await triagedPost(h, a, '1700000009.000002')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000009.000001', ts: nextTs() })
  await until(() => a.pushes.length === 3, 'first approved')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000009.000002', ts: nextTs() })
  await until(() => a.pushes.length === 4, 'second approved')
  assert.equal(threads.fold(h.daemon.store).requests[second].claimedBy, 'a')
})

test('B28 done with outcome deferred posts the wait note and frees the request', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const first = await triagedPost(h, a, '1700000010.000001', 'the login page fails')
  const second = await triagedPost(h, a, '1700000010.000002')
  for (const thread_ts of ['1700000010.000001', '1700000010.000002']) h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts, ts: nextTs() })
  await until(() => a.pushes.length === 4, 'both approved')
  assert.equal((await a.call('done', { session: 'a', request: second, outcome: 'deferred', waitsFor: first, summary: 'same files' })).ok, true)
  assert.equal(h.slack.posts.at(-1).text, `Waits for "the login page fails" (${first}) to finish.`)
  assert.equal(threads.fold(h.daemon.store).requests[second].state, 'approved')
  assert.equal((await a.call('next', { session: 'a' })).work, null)
})

test('B30 deregister frees claims at once', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const b = await session(h, 'b')
  const request = await triagedPost(h, a, '1700000005.000001')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000005.000001', ts: nextTs() })
  await until(() => a.pushes.length === 2, 'approved')
  assert.equal(threads.fold(h.daemon.store).requests[request].claimedBy, 'a')
  assert.equal((await a.call('bye', { session: 'a' })).ok, true)
  assert.ok((await b.call('next', { session: 'b' })).work)
})

test('B28 dead session frees its claims after 90 s without a heartbeat', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const b = await session(h, 'b')
  const request = await triagedPost(h, a, '1700000006.000001')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000006.000001', ts: nextTs() })
  await until(() => a.pushes.length === 2, 'approved')
  assert.equal(threads.fold(h.daemon.store).requests[request].claimedBy, 'a')
  h.clock.t += HEARTBEAT_DEAD_MS - 1000
  assert.equal((await b.call('heartbeat', { session: 'b' })).ok, true)
  h.daemon.sweep()
  assert.deepEqual([...h.daemon.sessions.keys()], ['a', 'b'])
  h.clock.t += 2000
  await b.call('heartbeat', { session: 'b' })
  h.daemon.sweep()
  assert.deepEqual([...h.daemon.sessions.keys()], ['b'])
  assert.ok((await b.call('next', { session: 'b' })).work)
})

test('a log write that fails never fails the daemon: the session still gets its answers', async () => {
  const h = await harness()
  rmSync(join(h.home, 'daemon.log'), { force: true })
  mkdirSync(join(h.home, 'daemon.log'))
  const a = await session(h, 'a')
  const esc = await a.call('escalate', { session: 'a', tool: 'Bash', input: { cmd: 'rm x' }, reason: 'delete', since: 'T0' })
  assert.equal(esc.ok, true)
  assert.equal((await a.call('heartbeat', { session: 'a' })).ok, true)
})

test('B26 a reply for a dead session is stored and the thread gets the notice', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const esc = await a.call('escalate', { session: 'a', tool: 'Bash', input: { cmd: 'rm x' }, reason: 'delete', since: 'T0' })
  assert.equal(esc.ok, true)
  const root = h.slack.posts[0]
  h.clock.t += HEARTBEAT_DEAD_MS + 1
  h.daemon.sweep()
  const thread = h.slack.posts[1].channel
  assert.equal(thread, 'DUOWNER')
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => h.slack.posts.length === 3, 'notice')
  assert.equal(h.slack.posts[2].text, NO_WORKER_NOTICE)
  assert.match(lookOf(h.slack.posts[2]), /^:zzz: \*No worker is free now\.\*/)
  assert.equal(root.text, 'Away mode since T0: escalations')
})

test('away escalations share one DM thread and a request escalation uses the request thread', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await a.call('escalate', { session: 'a', tool: 'Bash', input: { n: 1 }, reason: 'r1', since: 'T0' })
  await a.call('escalate', { session: 'a', tool: 'Bash', input: { n: 2 }, reason: 'r2', since: 'T0' })
  const dmThreads = h.slack.posts.filter((p) => p.thread_ts).map((p) => p.thread_ts)
  assert.deepEqual(dmThreads, ['1800000000.000001', '1800000000.000001'])
  assert.match(h.slack.posts[1].text, /Reply "yes" to allow this call one time\./)

  const request = await triagedPost(h, a, '1700000007.000001')
  await a.call('escalate', { session: 'a', tool: 'Bash', input: { n: 3 }, reason: 'r3', request })
  assert.equal(h.slack.posts.at(-1)?.thread_ts, '1700000007.000001')
})

// Task T-20261211-1146: the escalation post carries Block Kit blocks, and its text has no raw JSON of the call.
test('T-20261211-1146 an escalation is posted with blocks and no raw JSON', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const input = { questions: [{ question: 'Which store?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }
  await a.call('escalate', { session: 'a', kind: 'question', tool: 'AskUserQuestion', input, reason: 'The agent asks: Which store?', since: 'T0' })
  const post = h.slack.posts.at(-1)
  assert.equal(post.blocks[0].type, 'header')
  assert.doesNotMatch(post.text, /\{"questions"/)
  assert.match(post.text, /Which store\?/)
})

test('owner yes gives a one-time grant for the same call only', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await a.call('escalate', { session: 'a', tool: 'Bash', input: { b: 2, a: 1 }, reason: 'r', since: 'T0' })
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => a.pushes.length === 1, 'granted push')
  assert.equal((await a.call('grant', { session: 'a', tool: 'Bash', input: { n: 9 } })).granted, false)
  assert.equal((await a.call('grant', { session: 'a', tool: 'Bash', input: { a: 1, b: 2 } })).granted, true)
  assert.equal((await a.call('grant', { session: 'a', tool: 'Bash', input: { a: 1, b: 2 } })).granted, false)
})

test('long reply is cut and the full text is written to the home folder', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  const res = await c.call('reply', { channel: 'C1', thread: '1700.1', text: 'x'.repeat(5000) })
  assert.equal(res.ok, true)
  const sent = h.slack.posts[0].text
  assert.ok(sent.length <= 3500)
  const path = /\(cut; full text in (.+)\)$/.exec(sent)?.[1]
  assert.equal(readFileSync(/** @type {string} */ (path), 'utf8').length, 5000)
})

test('B32 stale sock is replaced and a live daemon is not', async () => {
  const home = mkdtempSync(join(tmpdir(), 'slack-stale-'))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(join(home, 'daemon.sock'))},()=>console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((r) => child.stdout.once('data', r))
  child.kill('SIGKILL')
  await new Promise((r) => child.once('exit', r))
  assert.equal(existsSync(join(home, 'daemon.sock')), true)

  const slack = await startFakeSlack()
  cleanups.push(() => slack.close())
  const opts = { home, slackBase: slack.base, readToken: async () => 't', getRouting: () => ROUTING, WebSocketImpl: slack.WebSocket, threads }
  const daemon = await startDaemon(opts)
  cleanups.push(() => daemon.stop())
  assert.equal((await (await client(daemon.sock)).call('heartbeat', { session: 'x' })).error, 'unknown-session')
  await assert.rejects(startDaemon(opts), { code: 'already-running' })
})

test('B35 catch-up after reconnect reads history and replies since the cursor, once', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  h.slack.message({ channel: 'C1', user: 'U9', text: 'first', ts: '1700000010.000001' })
  await until(() => c.pushes.length === 1, 'first post')
  h.slack.history.C1 = [
    { ts: '1700000012.000001', user: 'U9', text: 'missed b', reply_count: 1 },
    { ts: '1700000011.000001', user: 'U9', text: 'missed a' },
    { ts: '1700000010.000001', user: 'U9', text: 'first' },
  ]
  h.slack.replies['1700000012.000001'] = [
    { ts: '1700000012.000001', user: 'U9', text: 'missed b' },
    { ts: '1700000013.000001', user: 'U1', text: 'more context', thread_ts: '1700000012.000001' },
  ]
  h.slack.breakConnection()
  await until(() => h.slack.opens === 2, 'reconnect')
  await until(() => c.pushes.length === 4, 'caught up events')
  assert.deepEqual(c.pushes.map((p) => (p.push === 'post' ? p.text : p.push)), ['first', 'missed a', 'missed b', 'reply'])
  h.slack.message({ channel: 'C1', user: 'U9', text: 'missed a', ts: '1700000011.000001' })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(c.pushes.length, 4)
})

test('a disconnect envelope makes the daemon open a new connection', async () => {
  const h = await harness()
  h.slack.disconnect()
  await until(() => h.slack.opens === 2, 'reconnect')
})

test('B36 idle daemon exits after 12 h with no session and not before', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  h.clock.t += IDLE_EXIT_MS + 1
  h.daemon.sweep()
  assert.equal(h.exits.exit, 0)
  await c.call('bye', { session: 's1' })
  h.clock.t += IDLE_EXIT_MS - 1
  h.daemon.sweep()
  assert.equal(h.exits.exit, 0)
  h.clock.t += 2
  h.daemon.sweep()
  await until(() => h.exits.exit === 1, 'idle exit')
  assert.equal(existsSync(h.daemon.sock), false)
})

test('G8 tokens never reach the log or the store, and logged text is cut to 80 characters', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  const long = 'y'.repeat(200)
  h.slack.message({ channel: 'C1', user: 'U9', text: long, ts: nextTs() })
  await until(() => c.pushes.length === 1, 'post')
  await c.call('reply', { channel: 'C1', thread: '1.1', text: long })
  const log = readFileSync(join(h.home, 'daemon.log'), 'utf8')
  assert.ok(!log.includes(BOT_TOKEN) && !log.includes(APP_TOKEN))
  assert.ok(!log.includes('y'.repeat(81)))
  assert.ok(log.includes('y'.repeat(80)))
  assert.ok(!JSON.stringify(/** @type {any} */ (h.daemon).sessions).includes('xox'))
  assert.equal(statSync(join(h.home, 'daemon.log')).mode & 0o777, 0o600)
})

test('G8 a token that appears in an error text is redacted from the log', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  const res = await c.call('reply', { channel: 'C1', thread: '1.1', text: 'ok' })
  assert.equal(res.ok, true)
  const bad = await c.call('triaged', { request: `unknown-${BOT_TOKEN}`, kind: 'bug' })
  assert.equal(bad.ok, false)
  const log = readFileSync(join(h.home, 'daemon.log'), 'utf8')
  assert.ok(!log.includes(BOT_TOKEN))
})

test('B18 a working request goes back to triaged-wait at daemon start with a thread note', async () => {
  const home = mkdtempSync(join(tmpdir(), 'slack-recover-'))
  const seed = threads.openStore(join(home, 'threads.jsonl'))
  threads.register(seed, { session: 'old', repo: '/repo/one', pid: 1 })
  const { request } = threads.onPost(seed, { repo: '/repo/one', channel: 'C1', thread: '1700000020.000001', user: 'U9', text: 'bug' })
  threads.onTriage(seed, { request, kind: 'bug', related: true, safe: true, estimate: '<1h', reason: 'ok', verdict: 'ask' })
  threads.record(seed, { type: 'approved', request, user: 'U1', notes: '' })
  threads.claim(seed, { target: request, session: 'old' })
  const h = await harness({ home })
  await until(() => h.slack.posts.length === 1, 'restart note')
  assert.equal(h.slack.posts[0].text, 'Session restarted; approve again to continue.')
  assert.match(lookOf(h.slack.posts[0]), /^:arrows_counterclockwise: \*Session restarted\.\*/)
  assert.equal(threads.fold(h.daemon.store).requests[request].state, 'triaged-wait')
})

test('A1 routing comes from the most recent hello', async () => {
  const h = await harness({ getRouting: undefined })
  const first = await client(h.daemon.sock)
  const routing = (channels) => ({ channels, allow: ['UOWNER'], approvers: ['U1'] })
  await first.call('hello', { protocol: PROTOCOL, session: 's1', repo: '/repo/one', pid: 1, role: 'standby', routing: routing({ C1: '/repo/one' }) })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'one', ts: nextTs() })
  await until(() => first.pushes.length === 1, 'post routed by the first hello')
  const second = await client(h.daemon.sock)
  await second.call('hello', { protocol: PROTOCOL, session: 's2', repo: '/repo/two', pid: 2, role: 'standby', routing: routing({ C2: '/repo/two' }) })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'dropped now', ts: nextTs() })
  h.slack.message({ channel: 'C2', user: 'U9', text: 'two', ts: nextTs() })
  await until(() => second.pushes.length === 1, 'post routed by the second hello')
  assert.equal(first.pushes.length, 1)
})

test('A1 no hello means no routing and every event is dropped', async () => {
  const h = await harness({ getRouting: undefined })
  h.slack.message({ channel: 'C1', user: 'U9', text: 'early', ts: nextTs() })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(threads.fold(h.daemon.store).requests && Object.keys(threads.fold(h.daemon.store).requests).length, 0)
})

test('A3 alert posts to the owner DM at most once an hour', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  assert.deepEqual((await c.call('alert', { session: 's1', text: 'Claude needs /login on host' })).posted, true)
  assert.equal((await c.call('alert', { session: 's1', text: 'again' })).posted, false)
  assert.deepEqual(h.slack.posts.map((p) => [p.channel, p.text]), [['DUOWNER', 'Claude needs /login on host']])
  h.clock.t += 3_600_000
  assert.equal((await c.call('alert', { session: 's1', text: 'later' })).posted, true)
  assert.equal(h.slack.posts.length, 2)
  assert.equal((await c.call('alert', { text: 'x' })).error, 'unknown-session')
})

test('A4 the owner DM is opened once and its ID is used for posts', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  await c.call('post', { to: 'dm', text: 'one' })
  await c.call('post', { to: 'dm', text: 'two' })
  assert.deepEqual(h.slack.posts.map((p) => p.channel), ['DUOWNER', 'DUOWNER'])
  assert.equal(h.slack.calls.filter((x) => x.method === 'conversations.open').length, 1)
})

test('A4 catch-up reads the owner DM history after a reconnect', async () => {
  const h = await harness()
  const c = await session(h, 's1')
  await c.call('post', { to: 'dm', text: 'open the dm' })
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'first dm', ts: '1700000030.000001' })
  await until(() => c.pushes.length === 1, 'first dm')
  h.slack.history.DUOWNER = [
    { ts: '1700000031.000001', user: 'UOWNER', text: 'missed dm' },
    { ts: '1700000030.000001', user: 'UOWNER', text: 'first dm' },
  ]
  h.slack.breakConnection()
  await until(() => c.pushes.length === 2, 'missed dm')
  assert.equal(c.pushes[1].text, 'missed dm')
})

test('A5 sweep expires a request after 24 h and posts the notice in its thread', async () => {
  const h = await harness({ idleExitMs: 10 ** 15 })
  const c = await session(h, 's1')
  await triagedPost(h, c, '1700000040.000001')
  const posted = h.slack.posts.length
  h.clock.t = Date.now() + 25 * 3_600_000
  await c.call('heartbeat', { session: 's1' })
  h.daemon.sweep()
  await until(() => h.slack.posts.length === posted + 1, 'expiry notice')
  assert.deepEqual([h.slack.posts[posted].text, h.slack.posts[posted].thread_ts], ['Expired: no approval in 24 h.', '1700000040.000001'])
  h.daemon.sweep()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(h.slack.posts.length, posted + 1)
})

test('A8 the owner field is the DM target, is accepted without being in allow, and allow order means nothing', async () => {
  const routing = { channels: { C1: '/repo/one', dm: '/repo/one' }, owner: 'UBOSS', allow: ['UOTHER'], approvers: ['U1'] }
  const h = await harness({ getRouting: () => routing })
  const c = await session(h, 's1')
  await c.call('escalate', { session: 's1', tool: 'Bash', input: { n: 1 }, reason: 'r', since: 'T0' })
  assert.deepEqual(h.slack.posts.map((p) => p.channel), ['DUBOSS', 'DUBOSS'])
  assert.deepEqual(h.slack.calls.filter((x) => x.method === 'conversations.open').map((x) => x.query), [''])
  h.slack.message({ channel: 'DUBOSS', channel_type: 'im', user: 'UBOSS', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => c.pushes.length === 1, 'owner yes is a grant')
  assert.equal((await c.call('grant', { session: 's1', tool: 'Bash', input: { n: 1 } })).granted, true)
})

test('A8 an empty owner gives no-owner even when allow has users', async () => {
  const routing = { channels: { dm: '/repo/one' }, owner: '', allow: ['UOTHER'], approvers: [] }
  const h = await harness({ getRouting: () => routing })
  const c = await session(h, 's1')
  assert.equal((await c.call('post', { to: 'dm', text: 'x' })).error, 'no-owner')
  assert.equal((await c.call('alert', { session: 's1', text: 'x' })).error, 'no-owner')
  assert.equal(h.slack.calls.filter((x) => x.method === 'conversations.open').length, 0)
})

test('A9 post to dm with since goes into the period thread, made if missing', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const first = await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: 'digest one' })
  assert.equal(first.ok, true)
  assert.equal(h.slack.posts[0].text, 'Away mode since T0: escalations')
  assert.equal(h.slack.posts[1].text, 'digest one')
  assert.equal(h.slack.posts[1].thread_ts, '1800000000.000001')
  await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: 'digest two' })
  assert.equal(h.slack.posts.length, 3)
  assert.equal(h.slack.posts[2].thread_ts, '1800000000.000001')
})

test('A10 a question escalation asks for an answer, has no yes line, and yes grants nothing', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await a.call('escalate', { session: 'a', kind: 'question', tool: 'AskUserQuestion', input: { q: 1 }, reason: 'The agent asks: Which store?', since: 'T0' })
  const text = h.slack.posts.at(-1).text
  assert.match(text, /Which store\?/)
  assert.match(text, /Reply with your answer\.$/)
  assert.doesNotMatch(text, /"yes"/)
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => a.pushes.length === 1, 'direction push')
  assert.equal(a.pushes[0].kind, 'direction')
  assert.equal((await a.call('grant', { session: 'a', tool: 'AskUserQuestion', input: { q: 1 } })).granted, false)
})

const ANSWER = '# Report\n\n**Summary:** all done\n'

test('B14 daemon reply with an attachment uploads one file into the thread', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const done = await a.call('reply', { session: 'a', channel: 'C1', thread: '1.1', text: '**Summary:** all done', attachment: ANSWER })
  assert.equal(done.ok, true)
  const target = h.slack.calls.find((x) => x.method === 'files.getUploadURLExternal')
  assert.ok(target)
  assert.match(target.query, /^$/)
  assert.deepEqual(h.slack.uploads.map((u) => u.bytes), [ANSWER])
  assert.equal(h.slack.completes.length, 1)
  const [complete] = h.slack.completes
  assert.deepEqual([complete.channel_id, complete.thread_ts, complete.initial_comment], ['C1', '1.1', '**Summary:** all done'])
  assert.match(complete.files[0].title, /^answer-.*\.md$/)
  assert.equal(h.slack.posts.length, 0)
})

test('B15 daemon a dm post with an attachment uploads into the period thread', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  assert.equal((await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: 'the summary', attachment: ANSWER })).ok, true)
  assert.equal(h.slack.posts[0].text, 'Away mode since T0: escalations')
  const [complete] = h.slack.completes
  assert.deepEqual([complete.channel_id, complete.thread_ts, complete.initial_comment], ['DUOWNER', '1800000000.000001', 'the summary'])
  assert.deepEqual(h.slack.uploads.map((u) => u.bytes), [ANSWER])
})

test('B16 daemon a standby period thread has its own root text', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  assert.equal((await a.call('post', { session: 'a', to: 'dm', since: 'T1', period: 'standby', text: 'first' })).ok, true)
  assert.equal(h.slack.posts[0].text, 'Standby since T1: messages')
  assert.equal(h.slack.posts[1].text, 'first')
  assert.equal(h.slack.posts[1].thread_ts, '1800000000.000001')
})

test('T-20261210-8603 daemon a standby escalation with no request opens the standby thread', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const esc = await a.call('escalate', { session: 'a', tool: 'Bash', input: { cmd: 'rm x' }, reason: 'delete', since: 'T1', period: 'standby' })
  assert.equal(esc.ok, true)
  assert.equal(h.slack.posts[0].text, 'Standby since T1: messages')
  assert.equal(h.slack.posts[1].thread_ts, '1800000000.000001')
  assert.equal((await a.call('post', { session: 'a', to: 'dm', since: 'T1', period: 'standby', text: 'later' })).ok, true)
  assert.equal(h.slack.posts.filter((p) => !p.thread_ts).length, 1, 'one thread for the standby period')
})

test('G10 daemon a failed upload posts the message with the local path', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  h.slack.refused.add('files.getUploadURLExternal')
  const done = await a.call('reply', { session: 'a', channel: 'C1', thread: '1.1', text: 'the summary', attachment: ANSWER })
  assert.equal(done.ok, true)
  assert.equal(h.slack.completes.length, 0)
  const post = h.slack.posts[0]
  const path = /\(full text: (.+)\)$/.exec(post.text)?.[1]
  assert.ok(path, post.text)
  assert.equal(post.thread_ts, '1.1')
  assert.equal(readFileSync(path, 'utf8'), ANSWER)
})

test('G10 daemon a refused completion also posts the message with the local path', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  h.slack.refused.add('files.completeUploadExternal')
  await a.call('reply', { session: 'a', channel: 'C1', thread: '1.1', text: 'the summary', attachment: ANSWER })
  assert.match(h.slack.posts[0].text, /^the summary\n\(full text: .+\)$/)
})

// Review N1 (2026-12-12): a post with an attachment and no period thread dropped the attachment and answered ok.
for (const [name, args] of [['a channel', { to: 'C1' }], ['the dm without since', { to: 'dm' }]]) {
  test(`N1 daemon a post to ${name} with an attachment keeps the answer and posts its local path`, async () => {
    const h = await harness()
    const a = await session(h, 'a')
    assert.equal((await a.call('post', { session: 'a', ...args, text: 'the summary', attachment: ANSWER })).ok, true)
    const post = h.slack.posts.at(-1)
    const path = /\(full text: (.+)\)$/.exec(post.text)?.[1]
    assert.ok(path, post.text)
    assert.equal(readFileSync(path, 'utf8'), ANSWER)
  })
}

test('B19 daemon reply without an attachment posts text as before', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  assert.equal((await a.call('reply', { session: 'a', channel: 'C1', thread: '1.1', text: 'plain' })).ts, '1800000000.000001')
  assert.deepEqual(h.slack.calls.filter((x) => x.method.startsWith('files.')), [])
})

test('B20 daemon a dm post with since and no period keeps the away root text', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await a.call('post', { session: 'a', to: 'dm', since: 'T2', text: 'x' })
  assert.equal(h.slack.posts[0].text, 'Away mode since T2: escalations')
})

// Owner review of the Slack samples, 2026-12-12: the period root and the away report are Block Kit messages.
test('the away period root is posted with blocks that name the repository of the session', async () => {
  const h = await harness()
  const a = await session(h, 'a', '/repo/shark-skills')
  await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: 'x' })
  const root = h.slack.posts[0]
  assert.equal(root.text, 'Away mode since T0: escalations')
  assert.equal(root.blocks[0].text.text, ':crescent_moon: Away mode is on')
  assert.match(root.blocks[1].text.text, /^\*shark-skills\*/)
})

test('a dm post with a report uploads the digest as a file whose message is the report blocks: one message', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const report = { since: 'T0', endedAt: '2026-12-12T10:00:00.000Z', counts: { allow: 1, deny: 0, reconsider: 0, escalate: 0, 'hard-deny': 0, queued: 0 }, queued: [], escalated: [], digest: '# Away mode: T0\n\n- allow: 1\n' }
  assert.equal((await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: report.digest, report })).ok, true)
  assert.equal(h.slack.posts.length, 1, 'only the root is a chat message')
  const complete = h.slack.completes[0]
  assert.equal(complete.thread_ts, '1800000000.000001')
  assert.equal(complete.initial_comment, undefined)
  assert.equal(JSON.parse(complete.blocks)[0].text.text, ':sunrise: Away mode ended')
  assert.equal(h.slack.uploads[0].bytes, report.digest)
})

test('a report whose upload fails posts the report blocks with the local path of the digest', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  h.slack.refused.add('files.completeUploadExternal')
  const report = { since: 'T0', endedAt: '2026-12-12T10:00:00.000Z', counts: { allow: 0, deny: 0, reconsider: 0, escalate: 0, 'hard-deny': 0, queued: 0 }, queued: [], escalated: [], digest: '# Away mode: T0\n' }
  await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: report.digest, report })
  const post = h.slack.posts[1]
  assert.equal(post.blocks[0].text.text, ':sunrise: Away mode ended')
  const path = /full report: `(.+)`/.exec(post.blocks.at(-1).elements[0].text)?.[1]
  assert.ok(path, JSON.stringify(post.blocks.at(-1)))
  assert.equal(readFileSync(path, 'utf8'), report.digest)
})

// Owner report 2026-12-12: turning away mode on posted nothing; the root came only with the first message.
test('a dm post with start posts only the period root, one time', async () => {
  const h = await harness()
  const a = await session(h, 'a', '/repo/shark-skills')
  const started = await a.call('post', { session: 'a', to: 'dm', since: 'T5', text: 'start', start: true })
  assert.deepEqual([started.ok, started.channel, started.thread], [true, 'DUOWNER', '1800000000.000001'])
  assert.equal(h.slack.posts.length, 1)
  assert.equal(h.slack.posts[0].blocks[0].text.text, ':crescent_moon: Away mode is on')
  await a.call('post', { session: 'a', to: 'dm', since: 'T5', text: 'start', start: true })
  assert.equal(h.slack.posts.length, 1)
})

// Review of the interceptor, item 2 (2026-12-12): after the Mac slept, the sweep marked a live session dead.
test('a sweep after the machine slept keeps each session and gives it a fresh grace period', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  h.clock.t += 2 * 60 * 60 * 1000
  h.clock.slept += 2 * 60 * 60 * 1000
  h.daemon.sweep()
  assert.equal((await a.call('heartbeat', { session: 'a' })).ok, true)
  h.clock.t += HEARTBEAT_DEAD_MS + 1
  h.daemon.sweep()
  assert.equal((await a.call('heartbeat', { session: 'a' })).error, 'unknown-session')
})

// Task T-20261212-4821: the daemon kept the old code after a reload, while sessions were registered.
test('T-20261212-4821 a daemon whose files changed restarts itself, also with a registered session', async () => {
  let build = 'a'
  const h = await harness({ readBuild: () => build })
  await session(h, 's1')
  build = 'b'
  h.daemon.sweep()
  assert.equal(h.exits.restart, 0)
  h.daemon.sweep()
  await until(() => h.exits.exit === 1, 'self restart')
  assert.equal(h.exits.restart, 1)
  assert.equal(existsSync(h.daemon.sock), false)
})

test('T-20261212-4821 a request in work holds the restart until it is done, so its approval is kept', async () => {
  let build = 'a'
  const h = await harness({ readBuild: () => build })
  const a = await session(h, 'a')
  const request = await triagedPost(h, a, '1700000031.000001')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: '1700000031.000001', ts: nextTs() })
  await until(() => threads.fold(h.daemon.store).requests[request].state === 'working', 'claimed')
  build = 'b'
  for (let i = 0; i < 3; i++) h.daemon.sweep()
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(h.exits, { exit: 0, restart: 0 })
  assert.equal((await a.call('done', { session: 'a', request, summary: 'ok' })).ok, true)
  h.daemon.sweep()
  await until(() => h.exits.restart === 1, 'restart after the work')
})

test('T-20261212-4821 a client of a higher version makes the daemon leave without a new process of its own', async () => {
  const h = await harness({ readBuild: () => 'a', version: '0.7.0' })
  const c = await client(h.daemon.sock)
  const hello = await c.call('hello', { protocol: PROTOCOL, session: 's1', repo: '/repo/one', pid: 1, version: '0.8.0' })
  assert.deepEqual([hello.ok, hello.daemon], [true, '0.7.0'])
  h.daemon.sweep()
  await until(() => h.exits.exit === 1, 'exit')
  assert.equal(h.exits.restart, 0)
})

/** The first block text of a post, or undefined for a plain post. @param {any} post */
const lookOf = (post) => post?.blocks?.[0]?.text?.text

// Task T-20261212-1332: the daemon posts each request message with its Block Kit look.
test('T-20261212-1332 triage, refusal, approval, done and denial are posted with blocks', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const ts = '1700000051.000001'
  const request = await triagedPost(h, a, ts)
  assert.match(lookOf(h.slack.posts[0]), /^:inbox_tray: \*New request triaged\*/)
  assert.ok(h.slack.posts[0].blocks[1].elements[0].text.endsWith(request))
  h.slack.message({ channel: 'C1', user: 'U9', text: 'approved', thread_ts: ts, ts: nextTs() })
  await until(() => h.slack.posts.length === 2, 'refusal')
  assert.equal(lookOf(h.slack.posts[1]), ':lock: *Only an approver can approve.* Ask <@U1>, <@U2>.')
  h.slack.message({ channel: 'C1', user: 'U1', text: 'approved', thread_ts: ts, ts: nextTs() })
  await until(() => h.slack.posts.length === 3, 'approval')
  assert.match(lookOf(h.slack.posts[2]), /^:white_check_mark: \*Approved\* by <@U1>/)
  await until(() => a.pushes.at(-1)?.push === 'approved', 'claimed')
  await a.call('done', { session: 'a', request, summary: 'fixed' })
  assert.equal(lookOf(h.slack.posts[3]), ':tada: *Done:* fixed')
  const other = await triagedPost(h, a, '1700000052.000001')
  await a.call('triaged', { request: other, kind: 'feature', reason: 'too big', verdict: 'deny' })
  assert.equal(lookOf(h.slack.posts.at(-1)), ':no_entry: *Denied:* new feature request.\ntoo big')
})

test('T-20261212-1332 expired is posted with blocks', async () => {
  const h = await harness({ idleExitMs: 10 ** 15 })
  const a = await session(h, 'a')
  await triagedPost(h, a, '1700000053.000001')
  const posted = h.slack.posts.length
  h.clock.t = Date.now() + 25 * 60 * 60 * 1000
  await a.call('heartbeat', { session: 'a' })
  h.daemon.sweep()
  await until(() => h.slack.posts.length > posted, 'expired')
  assert.match(lookOf(h.slack.posts.at(-1)), /^:hourglass: \*Expired:\*/)
})

test('T-20261212-1332 each owner reply to an escalation gets one confirmation, and a later yes still grants', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const thread = '1800000000.000001'
  await a.call('escalate', { session: 'a', tool: 'Bash', input: { command: 'ls' }, reason: 'r', since: 'T0' })
  const say = async (text) => {
    const n = h.slack.posts.length
    h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text, thread_ts: thread, ts: nextTs() })
    await until(() => h.slack.posts.length === n + 1, `confirmation of ${text}`)
    assert.equal(h.slack.posts.at(-1).thread_ts, thread)
    return lookOf(h.slack.posts.at(-1))
  }
  assert.match(await say('why?'), /^:speech_balloon: \*Received\.\*/)
  assert.match(await say('no'), /^:no_entry: \*Not allowed:\* `Bash`/)
  assert.equal(await say('yes'), ':white_check_mark: *Allowed one time:* `Bash` by <@UOWNER>')
  assert.equal(a.pushes.length, 3)
  assert.equal((await a.call('grant', { session: 'a', tool: 'Bash', input: { command: 'ls' } })).granted, true)
})

test('T-20261212-1332 an answer to a question is confirmed; a reply that belongs to no escalation gets no confirmation', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  await a.call('escalate', { session: 'a', kind: 'question', tool: 'AskUserQuestion', input: { q: 1 }, reason: 'The agent asks: Which store?', since: 'T0' })
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'yes', thread_ts: '1800000000.000001', ts: nextTs() })
  await until(() => h.slack.posts.length === 3, 'answer confirmation')
  assert.equal(lookOf(h.slack.posts[2]), ':speech_balloon: *Answer received:* yes')
  await a.call('post', { session: 'a', to: 'dm', since: 'T7', text: 'x', start: true })
  const posted = h.slack.posts.length
  h.slack.message({ channel: 'DUOWNER', channel_type: 'im', user: 'UOWNER', text: 'hello', thread_ts: `1800000000.${String(posted).padStart(6, '0')}`, ts: nextTs() })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(h.slack.posts.length, posted)
})

test('D-20261212-14dd a file in a request thread carries the request id, and a DM file the date', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  const request = await triagedPost(h, a, '1700000061.000001')
  await a.call('reply', { session: 'a', channel: 'C1', thread: '1700000061.000001', text: 's', attachment: ANSWER })
  await a.call('post', { session: 'a', to: 'dm', since: 'T0', text: 's', attachment: ANSWER })
  const titles = h.slack.completes.map((c) => c.files[0].title)
  assert.match(titles[0], new RegExp(`^answer-${request}-\\d{4}\\.md$`))
  assert.match(titles[1], /^answer-\d{4}-\d{2}-\d{2}-\d{4}\.md$/)
})

test('two answers of one thread in the same minute keep both local copies', async () => {
  const h = await harness()
  const a = await session(h, 'a')
  h.slack.refused.add('files.completeUploadExternal')
  const paths = []
  for (const attachment of ['first', 'second']) {
    await a.call('reply', { session: 'a', channel: 'C1', thread: '1.1', text: 's', attachment })
    paths.push(/\(full text: (.+)\)$/.exec(h.slack.posts.at(-1).text)?.[1])
    h.clock.t += 1
  }
  assert.deepEqual(paths.map((p) => readFileSync(/** @type {string} */ (p), 'utf8')), ['first', 'second'])
})
