import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, afterEach, describe, test } from 'node:test'
import { TOOLS, readRouting, repoFor, serveChannel, toNotification } from './slack.mjs'

const homes = []
const stops = []
const freshHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'slack-server-'))
  homes.push(home)
  return home
}
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})
after(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

const ON = { SLACK_ENABLED: 'true', SLACK_OWNER: 'U7', SLACK_CHANNELS: 'C1=/work/app,dm=/work/app', SLACK_ALLOW: 'U9', SLACK_APPROVERS: 'U1,U2' }

/** A daemon that answers the contract ops and keeps what it got. */
async function fakeDaemon(home, { answer = () => ({}) } = {}) {
  const got = []
  const conns = new Set()
  const server = createServer((conn) => {
    conns.add(conn)
    let buffer = ''
    conn.on('data', (chunk) => {
      buffer += chunk
      for (const line of buffer.split('\n').slice(0, -1)) {
        const message = JSON.parse(line)
        got.push(message)
        conn.write(`${JSON.stringify({ id: message.id, ok: true, ...(message.op === 'next' ? { work: null } : {}), ...answer(message) })}\n`)
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1)
    })
    conn.on('error', () => {})
  })
  await new Promise((resolve) => server.listen(join(home, 'daemon.sock'), resolve))
  stops.push(() => new Promise((resolve) => (conns.forEach((c) => c.destroy()), server.close(resolve))))
  return { got, conns, push: (message) => conns.forEach((c) => c.write(`${JSON.stringify(message)}\n`)) }
}

function startServer(env, options = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const lines = []
  output.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean).map((l) => JSON.parse(l))))
  const server = serveChannel({ input, output, env, cwd: '/work/app/sub', heartbeatMs: 50, daemonWaitMs: 2000, ...options })
  stops.push(() => server.stop())
  const rpc = (id, method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  const reply = async (id) => {
    for (let i = 0; i < 200 && !lines.some((l) => l.id === id); i++) await new Promise((r) => setTimeout(r, 25))
    return lines.find((l) => l.id === id)
  }
  const waitFor = async (test) => {
    for (let i = 0; i < 200 && !lines.some(test); i++) await new Promise((r) => setTimeout(r, 25))
    return lines.find(test)
  }
  return { server, input, lines, rpc, reply, waitFor }
}

describe('slack channel server', () => {
  test('it declares the channel capability, the instructions and the tools', async () => {
    const home = freshHome()
    const s = startServer({ SHARK_SLACK_HOME: home })
    s.rpc(1, 'initialize', { protocolVersion: '2025-06-18' })
    s.rpc(2, 'tools/list', {})
    const init = (await s.reply(1)).result
    assert.deepEqual(init.capabilities.experimental, { 'claude/channel': {} })
    assert.ok(init.capabilities.tools)
    assert.match(init.instructions, /shark-slack/)
    const names = (await s.reply(2)).result.tools.map((t) => t.name)
    assert.deepEqual(names, ['reply', 'post', 'triaged', 'request', 'escalate', 'grant', 'done', 'alert', 'role'])
    assert.deepEqual(TOOLS.map((t) => t.name), names)
    const props = (name) => Object.keys(TOOLS.find((t) => t.name === name).inputSchema.properties)
    assert.ok(props('escalate').includes('kind'))
    assert.ok(props('post').includes('since'))
  })

  // Review of the interceptor, item 2 (2026-12-12): a session that the daemon forgot got unknown-session for 57 min.
  test('a heartbeat that answers unknown-session makes the server register again', async () => {
    const home = freshHome()
    let refused = 0
    const daemon = await fakeDaemon(home, { answer: (m) => (m.op === 'heartbeat' && refused++ === 0 ? { ok: false, error: 'unknown-session' } : {}) })
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    await s.server.ready()
    for (let i = 0; i < 200 && daemon.got.filter((m) => m.op === 'hello').length < 2; i++) await new Promise((r) => setTimeout(r, 25))
    assert.equal(daemon.got.filter((m) => m.op === 'hello').length, 2)
  })

  // Task T-20261212-4821: after a daemon restart the server waited for its next beat, so a daemon of older code could come back first.
  test('it names its plugin version in hello, and registers again at once when the daemon goes away', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON }, { heartbeatMs: 60_000 })
    await s.server.ready()
    const hellos = () => daemon.got.filter((m) => m.op === 'hello')
    assert.match(hellos()[0].version, /^\d+\.\d+\.\d+$/)
    daemon.conns.forEach((c) => c.destroy())
    for (let i = 0; i < 80 && hellos().length < 2; i++) await new Promise((r) => setTimeout(r, 25))
    assert.equal(hellos().length, 2)
  })

  test('a daemon that drops each link gets one quick try in each heartbeat period', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON }, { heartbeatMs: 60_000 })
    await s.server.ready()
    for (let i = 0; i < 20; i++) {
      daemon.conns.forEach((c) => c.destroy())
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(daemon.got.filter((m) => m.op === 'hello').length, 2)
  })

  test('it registers with the routing of the settings, beats, and says bye at stdin close', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    await s.server.ready()
    const hello = daemon.got.find((m) => m.op === 'hello')
    assert.equal(hello.protocol, 1)
    assert.equal(hello.repo, '/work/app')
    assert.deepEqual(hello.routing, { owner: 'U7', channels: { C1: '/work/app', dm: '/work/app' }, allow: ['U9'], approvers: ['U1', 'U2'] })
    assert.equal(hello.session, s.server.sessionId)
    for (let i = 0; i < 100 && !daemon.got.some((m) => m.op === 'heartbeat'); i++) await new Promise((r) => setTimeout(r, 25))
    assert.ok(daemon.got.some((m) => m.op === 'heartbeat' && m.session === s.server.sessionId))
    s.input.end()
    for (let i = 0; i < 100 && !daemon.got.some((m) => m.op === 'bye'); i++) await new Promise((r) => setTimeout(r, 25))
    assert.ok(daemon.got.some((m) => m.op === 'bye'))
  })

  test('a daemon push becomes a channel notification with identifier keys', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    await s.server.ready()
    daemon.push({ push: 'post', request: 'R-1', channel: 'C1', user: 'U5', thread: '1.1', text: 'the export button gives 500' })
    const note = await s.waitFor((l) => l.method === 'notifications/claude/channel')
    assert.deepEqual(note.params, { content: 'the export button gives 500', meta: { kind: 'post', request: 'R-1', channel: 'C1', user: 'U5', thread: '1.1' } })
  })

  test('push kinds approved and reply carry the request or the escalation', () => {
    assert.deepEqual(toNotification({ push: 'approved', request: 'R-1', channel: 'C1', user: 'U1', thread: '1.1' }).meta, { kind: 'approved', request: 'R-1', channel: 'C1', user: 'U1', thread: '1.1' })
    const reply = toNotification({ push: 'reply', kind: 'direction', target: 'escalation', id: 'E-2', channel: 'D1', user: 'U9', thread: '2.2', text: 'use the scratchpad' })
    assert.deepEqual(reply, { content: 'use the scratchpad', meta: { kind: 'reply', escalation: 'E-2', channel: 'D1', user: 'U9', thread: '2.2' } })
    assert.equal(toNotification({ push: 'other' }), null)
  })

  test('B22 a long text is cut to 3,500 characters', () => {
    const note = toNotification({ push: 'post', request: 'R-1', text: 'x'.repeat(9000) })
    assert.equal(note.content.length, 3500)
  })

  test('the tools reach the daemon with the session, and a daemon error is a tool error', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home, { answer: (m) => (m.op === 'reply' ? { ts: '9.9' } : m.op === 'grant' ? { ok: false, error: 'forbidden', message: 'no' } : {}) })
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    s.rpc(1, 'tools/call', { name: 'reply', arguments: { channel: 'C1', thread: '1.1', text: 'hi' } })
    const ok = (await s.reply(1)).result
    assert.deepEqual(JSON.parse(ok.content[0].text), { ts: '9.9' })
    assert.deepEqual(daemon.got.find((m) => m.op === 'reply'), { id: 3, op: 'reply', channel: 'C1', thread: '1.1', text: 'hi', session: s.server.sessionId })
    s.rpc(2, 'tools/call', { name: 'grant', arguments: { tool: 'Bash', input: {} } })
    const bad = (await s.reply(2)).result
    assert.equal(bad.isError, true)
    assert.equal(JSON.parse(bad.content[0].text).error, 'forbidden')
  })

  test('R5 a session says client in hello, the role tool changes it, and a new hello keeps the last role', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    await s.server.ready()
    assert.equal(daemon.got.find((m) => m.op === 'hello').role, 'client')
    s.rpc(1, 'tools/call', { name: 'role', arguments: { role: 'standby' } })
    assert.equal((await s.reply(1)).result.isError, undefined)
    assert.deepEqual(daemon.got.find((m) => m.op === 'role'), { id: daemon.got.find((m) => m.op === 'role').id, op: 'role', role: 'standby', session: s.server.sessionId })
    daemon.conns.forEach((c) => c.destroy())
    for (let i = 0; i < 100 && daemon.got.filter((m) => m.op === 'hello').length < 2; i++) await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual(daemon.got.filter((m) => m.op === 'hello').map((m) => m.role), ['client', 'standby'])
  })

  test('R5 a refused role leaves the role of the next hello as it was', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home, { answer: (m) => (m.op === 'role' ? { ok: false, error: 'bad-role', message: 'no' } : {}) })
    const s = startServer({ SHARK_SLACK_HOME: home, ...ON })
    await s.server.ready()
    s.rpc(1, 'tools/call', { name: 'role', arguments: { role: 'boss' } })
    assert.equal((await s.reply(1)).result.isError, true)
    daemon.conns.forEach((c) => c.destroy())
    for (let i = 0; i < 100 && daemon.got.filter((m) => m.op === 'hello').length < 2; i++) await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual(daemon.got.filter((m) => m.op === 'hello').map((m) => m.role), ['client', 'client'])
  })

  test('slack off: the server does not connect and each tool says so', async () => {
    const home = freshHome()
    const daemon = await fakeDaemon(home)
    const s = startServer({ SHARK_SLACK_HOME: home, SLACK_ENABLED: 'false' })
    s.rpc(1, 'tools/call', { name: 'request', arguments: { id: 'R-1' } })
    const answer = (await s.reply(1)).result
    assert.equal(answer.isError, true)
    assert.match(JSON.parse(answer.content[0].text).message, /off/)
    assert.deepEqual(daemon.got, [])
  })

  test('first session starts the daemon', async () => {
    const home = freshHome()
    const script = join(home, 'fake-daemon.mjs')
    writeFileSync(
      script,
      `import { createServer } from 'node:net'
const server = createServer((c) => c.on('data', (d) => { for (const l of String(d).split('\\n').filter(Boolean)) { const m = JSON.parse(l); c.write(JSON.stringify({ id: m.id, ok: true, work: null }) + '\\n') } }))
server.listen(process.env.SHARK_SLACK_HOME + '/daemon.sock')
setTimeout(() => process.exit(0), 5000)
`,
    )
    const s = startServer({ SHARK_SLACK_HOME: home, SHARK_SLACK_DAEMON: script, ...ON })
    s.rpc(1, 'tools/call', { name: 'request', arguments: { id: 'R-1' } })
    const answer = (await s.reply(1)).result
    assert.equal(answer.isError, undefined)
  })

  test('daemon that never answers: the tool fails with daemon-down and the session goes on', async () => {
    const home = freshHome()
    const script = join(home, 'dead-daemon.mjs')
    writeFileSync(script, 'process.exit(1)\n')
    const s = startServer({ SHARK_SLACK_HOME: home, SHARK_SLACK_DAEMON: script, ...ON }, { daemonWaitMs: 400 })
    s.rpc(1, 'tools/call', { name: 'request', arguments: { id: 'R-1' } })
    const answer = (await s.reply(1)).result
    assert.equal(answer.isError, true)
    assert.equal(JSON.parse(answer.content[0].text).error, 'daemon-down')
  })

  test('A1 an unresolved setting falls back to routing.json', () => {
    const home = freshHome()
    writeFileSync(join(home, 'routing.json'), JSON.stringify({ enabled: true, channels: { C2: '/r' }, allow: ['U9'], approvers: ['U1'] }))
    const env = { SLACK_ENABLED: '${user_config.slack}' }
    assert.deepEqual(readRouting(env, home), { enabled: true, owner: '', channels: { C2: '/r' }, allow: ['U9'], approvers: ['U1'] })
    assert.equal(readRouting({}, freshHome()).enabled, false)
  })

  test('B19 the routing carries SLACK_PARALLEL as a number, and leaves it out when absent or unresolved', () => {
    const home = freshHome()
    assert.equal(readRouting({ ...ON, SLACK_PARALLEL: '3' }, home).parallel, 3)
    assert.equal('parallel' in readRouting(ON, home), false)
    assert.equal('parallel' in readRouting({ ...ON, SLACK_PARALLEL: '${user_config.slackParallel}' }, home), false)
  })

  test('B28 the done tool takes an outcome and the request it waits for', () => {
    const done = TOOLS.find((t) => t.name === 'done')
    assert.deepEqual(Object.keys(done.inputSchema.properties).sort(), ['outcome', 'request', 'summary', 'waitsFor'])
    assert.deepEqual(done.inputSchema.required, ['request', 'summary'])
  })

  test('the repository of a session is the longest mapped path that holds its folder', () => {
    assert.equal(repoFor('/w/app/x', { C1: '/w', C2: '/w/app' }), '/w/app')
    assert.equal(repoFor('/other', { C1: '/w' }), '/other')
  })
})
