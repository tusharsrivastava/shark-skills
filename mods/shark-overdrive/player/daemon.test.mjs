// @ts-check
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startTrack } from './backend.mjs'
import { askDaemon, parseCommand, startDaemon } from './daemon.mjs'
import { makeDoubles } from './testdata/doubles.mjs'

const TESTDATA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'testdata')
const THREE = path.join(TESTDATA, 'three.m3u')
const LOFI_FILE = path.join(TESTDATA, 'lofi.m3u8')
const WHOLE_NIGHT_FILE = path.join(TESTDATA, 'the-whole-night.m3u8')
const ONE = 'http://127.0.0.1:9/one.mp3'

/** @type {Array<() => Promise<void> | void>} */
const cleanups = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

/** @param {any} doubles @param {{ playlist?: string, cache?: string }} [over] */
async function boot(doubles, over = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-d-'))
  const socketPath = path.join(tmp, 's.sock')
  const daemon = await startDaemon({
    dataDir: tmp,
    socketPath,
    playlist: over.playlist ?? THREE,
    cache: over.cache ?? '200',
    pruneMs: 60_000,
    userAgent: 'test/0',
    build: 'b1',
    lofijazzBase: `${TESTDATA}/`,
    deps: doubles.deps,
  })
  cleanups.push(async () => {
    await daemon.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  await daemon.ready
  const send = async (/** @type {string} */ cmd, /** @type {string[]} */ ...args) => {
    const reply = await askDaemon(socketPath, cmd, args, 5000)
    assert.equal(reply.down, false, `daemon answers ${cmd}`)
    return /** @type {any} */ (reply)
  }
  return { send, tmp, daemon, socketPath }
}

/** @param {() => Promise<boolean> | boolean} check */
async function until(check, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('condition not met in time')
}

/** Connects a watcher and records each line with its time in ms since the connect. @param {string} socketPath */
function watcher(socketPath) {
  /** @type {Array<{ at: number, status: any }>} */
  const lines = []
  const started = Date.now()
  let buf = ''
  const sock = net.connect(socketPath)
  const closed = new Promise((resolve) => sock.on('close', () => resolve(undefined)))
  sock.setEncoding('utf8')
  sock.on('error', () => {})
  sock.on('connect', () => sock.write(`${JSON.stringify({ v: 1, cmd: 'watch', args: [] })}\n`))
  sock.on('data', (chunk) => {
    buf += chunk
    const parts = buf.split('\n')
    buf = parts.pop() ?? ''
    for (const part of parts) lines.push({ at: Date.now() - started, status: JSON.parse(part) })
  })
  cleanups.push(() => void sock.destroy())
  return { lines, closed }
}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('command grammar', () => {
  test('parseCommand accepts the commands of the contract and rejects the rest', () => {
    assert.deepEqual(parseCommand(['volume', '-5']), { cmd: 'volume', args: ['-5'] })
    assert.deepEqual(parseCommand(['join', '12', 's1']), { cmd: 'join', args: ['12', 's1'] })
    for (const bad of [['fly'], ['volume', 'x'], ['join', '0', 's'], ['join', '1.5', 's'], ['shuffle', 'maybe'], ['cache', '75'], ['playlist', 'rel/a.m3u'], ['play', 'now'], []]) {
      assert.equal(parseCommand(bad), null, bad.join(' '))
    }
    assert.ok(parseCommand(['playlist', 'default']))
    assert.ok(parseCommand(['playlist', 'lofijazz:the-whole-night']))
  })
})

describe('daemon with doubles', () => {
  test('the status names the build', async () => {
    const { send } = await boot(makeDoubles())
    assert.equal((await send('status')).status.build, 'b1')
  })

  test('missing tool gives no-backend and no track', async () => {
    const doubles = makeDoubles({ detectResult: { missing: ['ffplay'] } })
    const { send } = await boot(doubles)
    const reply = await send('play')
    assert.equal(reply.status.state, 'idle')
    assert.equal(reply.status.error.code, 'no-backend')
    assert.match(reply.status.error.text, /^Music needs ffplay and ffmpeg/)
    assert.equal(doubles.calls.startTrack.length, 0)
    const before = doubles.calls.detect.length
    await send('play')
    assert.equal(doubles.calls.detect.length, before + 1, 'detect runs again at each play')
  })

  test('a backend that appears later is used at the next play', async () => {
    const doubles = makeDoubles({ detectResult: { missing: ['ffmpeg', 'ffplay'] } })
    const { send } = await boot(doubles)
    await send('play')
    doubles.detectResult = { bins: { ffmpeg: '/f', ffplay: '/p' } }
    const reply = await send('play')
    assert.equal(reply.status.state, 'playing')
    assert.equal(reply.status.error, null)
  })

  test('cache command sets the cap at once', async () => {
    const doubles = makeDoubles({ cachedUrls: ['https://purrplecat-audio.pages.dev/audio/album-a/01-cozy.mp3'] })
    const { send } = await boot(doubles, { playlist: 'lofijazz:lofi' })
    await send('play')
    const reply = await send('cache', '50')
    assert.deepEqual(doubles.calls.setCap, [{ capBytes: 50_000_000, keep: ['/fake/cache/01-cozy.mp3'] }])
    assert.equal(reply.status.error, null)
    doubles.setCapResult = { kind: 'failed', code: 'cache-failed' }
    const failed = await send('cache', 'off')
    assert.equal(failed.status.error.code, 'cache-failed')
  })

  test('next stops before it starts', async () => {
    const doubles = makeDoubles()
    doubles.stopDelayMs = 60
    const { send } = await boot(doubles)
    await send('play')
    const reply = await send('next')
    assert.deepEqual(doubles.events, ['startTrack:http://127.0.0.1:9/one.mp3', 'stop-resolved:0', 'startTrack:http://127.0.0.1:9/two.mp3'])
    assert.equal(reply.status.track.index, 1)
    assert.equal(reply.status.track.title, 'Second')
  })

  test('failed playlist keeps the old source', async () => {
    const server = http.createServer((_, res) => res.writeHead(404).end())
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
    cleanups.push(() => void server.close())
    const { port } = /** @type {any} */ (server.address())
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    const before = (await send('play')).status
    const reply = await send('playlist', `http://127.0.0.1:${port}/missing.m3u`)
    assert.equal(reply.status.error.code, 'playlist-unreadable')
    assert.deepEqual(reply.status.source, before.source)
    assert.equal(reply.status.track.title, before.track.title)
    assert.equal(reply.status.state, 'playing')
    assert.equal(doubles.handles[0].stopped, false)
  })

  test('three failures stop with track-failed', async () => {
    const failed = { kind: 'failed', child: 'ffmpeg', code: 1, signal: null }
    const doubles = makeDoubles({ autoEnd: () => failed })
    const { send } = await boot(doubles)
    await send('play')
    await until(async () => (await send('status')).status.state === 'idle')
    const { status } = await send('status')
    assert.equal(status.error.code, 'track-failed')
    assert.equal(status.track, null)
    assert.deepEqual(doubles.calls.startTrack.map((c) => c.source), ['http://127.0.0.1:9/one.mp3', 'http://127.0.0.1:9/two.mp3', 'http://127.0.0.1:9/three.mp3'])
  })

  test('one failure starts the next entry and a normal end resets the count', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    doubles.fireEnd(0, { kind: 'failed', child: 'ffplay', code: 1, signal: null })
    await until(() => doubles.calls.startTrack.length === 2)
    assert.equal((await send('status')).status.track.index, 1)
  })

  test('the list wraps at the end', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    for (let i = 0; i < 3; i++) {
      doubles.fireEnd(i, { kind: 'ended' })
      await until(() => doubles.calls.startTrack.length === i + 2)
    }
    assert.equal(doubles.calls.startTrack[3].source, ONE)
    const { status } = await send('status')
    assert.equal(status.state, 'playing')
    assert.equal(status.track.index, 0)
  })

  test('lofijazz tracks use the cache', async () => {
    const doubles = makeDoubles({ cachedUrls: ['https://purrplecat-audio.pages.dev/audio/album-a/01-cozy.mp3'] })
    const { send } = await boot(doubles, { playlist: 'lofijazz:lofi' })
    const { status } = await send('play')
    assert.equal(status.source.kind, 'lofijazz')
    assert.equal(doubles.calls.startTrack[0].source, '/fake/cache/01-cozy.mp3')
    assert.deepEqual(doubles.calls.prefetch, [{ url: 'https://purrplecat-audio.pages.dev/audio/album-a/02-warm.mp3', keep: ['/fake/cache/01-cozy.mp3'] }])
    assert.equal(status.credit.text, 'Music by Purrple Cat')
  })

  test('other playlists do not touch the cache', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    assert.deepEqual(doubles.calls.sourceFor, [])
    assert.deepEqual(doubles.calls.prefetch, [])
    assert.equal((await send('status')).status.credit, null)
  })

  test('a prefetch failure shows its error and the track plays on', async () => {
    const doubles = makeDoubles()
    doubles.prefetchResult = { kind: 'failed', code: 'network' }
    const { send } = await boot(doubles, { playlist: 'lofijazz:lofi' })
    await send('play')
    await until(async () => (await send('status')).status.error?.code === 'network')
    assert.equal((await send('status')).status.state, 'playing')
  })

  test('status art follows artFor', async () => {
    const art = { png: '/a.png', rgba: '/a.rgba', album: 'x' }
    const doubles = makeDoubles()
    doubles.artResults.push(art, null)
    const { send } = await boot(doubles)
    await send('play')
    await until(async () => (await send('status')).status.art !== null)
    assert.deepEqual((await send('status')).status.art, art)
    await send('next')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const { status } = await send('status')
    assert.equal(status.art, null)
    assert.equal(status.error, null)
  })

  test('pause, play and volume reach the handle', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    assert.equal((await send('pause')).status.state, 'paused')
    assert.equal(doubles.handles[0].paused, true)
    assert.equal((await send('play')).status.state, 'playing')
    assert.equal(doubles.handles[0].paused, false)
    const loud = await send('volume', '150')
    assert.equal(loud.status.volume, 100)
    assert.equal(doubles.handles[0].volume, 100)
    assert.equal((await send('volume', '-5')).status.volume, 0)
  })

  test('status reports the position of the handle as an integer', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    doubles.handles[0].position = 12.9
    const { status } = await send('status')
    assert.equal(status.track.positionSec, 12)
    assert.equal(status.track.artist, 'Artist One')
    assert.equal(status.track.durationSec, 100)
    assert.equal(status.source.title, 'Three tracks')
    assert.equal(status.source.tracks, 3)
  })

  test('playlist default restores the setting of the daemon', async () => {
    const { send } = await boot(makeDoubles())
    assert.equal((await send('playlist', 'lofijazz:lofi')).status.source.id, 'lofijazz:lofi')
    const reply = await send('playlist', 'default')
    assert.equal(reply.status.source.id, THREE)
    assert.equal(reply.status.source.tracks, 3)
  })

  test('playlist default without a setting gives the lofijazz default', async () => {
    const { send } = await boot(makeDoubles(), { playlist: '' })
    assert.equal((await send('status')).status.source.id, 'lofijazz:the-whole-night')
    await send('playlist', 'lofijazz:lofi')
    const reply = await send('playlist', 'default')
    assert.equal(reply.status.source.id, 'lofijazz:the-whole-night')
    assert.equal(reply.status.error, null)
  })

  test('default playlist follows the setting', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    const same = await send('default-playlist', THREE)
    assert.equal(doubles.calls.startTrack.length, 1, 'the same value changes nothing')
    assert.equal(same.status.source.id, THREE)
    const switched = await send('default-playlist', LOFI_FILE)
    assert.equal(switched.status.source.id, LOFI_FILE)
    assert.equal(switched.status.track.index, 0)
    assert.equal(switched.status.state, 'playing')
    assert.equal(doubles.handles[0].stopped, true)
    assert.equal((await send('playlist', THREE)).status.source.id, THREE)
    assert.equal((await send('playlist', 'default')).status.source.id, LOFI_FILE)
    await send('playlist', THREE)
    const kept = await send('default-playlist', WHOLE_NIGHT_FILE)
    assert.equal(kept.status.source.id, THREE)
    assert.equal((await send('playlist', 'default')).status.source.id, WHOLE_NIGHT_FILE)
  })

  test('default playlist keeps paused and idle states', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    assert.equal((await send('default-playlist', LOFI_FILE)).status.state, 'idle')
    await send('play')
    await send('pause')
    const reply = await send('default-playlist', WHOLE_NIGHT_FILE)
    assert.equal(reply.status.state, 'paused')
    assert.equal(reply.status.source.id, WHOLE_NIGHT_FILE)
    assert.equal(doubles.handles.at(-1).paused, true)
  })

  test('failure while paused stays paused', async () => {
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('play')
    await send('pause')
    doubles.fireEnd(0, { kind: 'failed', child: 'ffmpeg', code: 1, signal: null })
    await until(() => doubles.calls.startTrack.length === 2)
    const { status } = await send('status')
    assert.equal(status.state, 'paused')
    assert.equal(status.track.index, 1)
    assert.equal(doubles.handles[1].paused, true)
  })

  test('first volume is 70', async () => {
    const { send } = await boot(makeDoubles())
    assert.equal((await send('status')).status.volume, 70)
  })

  test('a bad request gets bad-command', async () => {
    const { send } = await boot(makeDoubles())
    const reply = await send('volume', 'loud')
    assert.deepEqual({ ok: reply.ok, code: reply.code }, { ok: false, code: 'bad-command' })
  })
})

describe('the watch command', () => {
  test('watch streams the status while playing', async () => {
    const { send, socketPath } = await boot(makeDoubles())
    await send('play')
    const { lines } = watcher(socketPath)
    await until(() => lines.length === 1)
    assert.ok(lines[0].at < 500, 'the first line comes at once')
    await sleep(3900)
    assert.ok(lines.length >= 3 && lines.length <= 5, `lines in 4 s: ${lines.length}`)
    for (const { status } of lines) {
      assert.equal(status.v, 1)
      assert.equal(status.state, 'playing')
    }
  })

  test('watch sends a line at each change', async () => {
    const { send, socketPath } = await boot(makeDoubles())
    await send('play')
    await send('pause')
    const { lines } = watcher(socketPath)
    await until(() => lines.length === 1)
    assert.equal(lines[0].status.state, 'paused')
    const before = Date.now()
    await send('volume', '30')
    await until(() => lines.length === 2, 200)
    assert.ok(Date.now() - before < 200)
    assert.equal(lines[1].status.volume, 30)
    await sleep(1500)
    assert.equal(lines.length, 2, 'no position lines while paused')
  })

  test('watch ends when the daemon stops', async () => {
    const { send, socketPath } = await boot(makeDoubles())
    const { closed, lines } = watcher(socketPath)
    await until(() => lines.length === 1)
    await send('quit')
    await Promise.race([closed, sleep(3000).then(() => assert.fail('the watcher connection stays open'))])
  })

  test('several watchers get the same change', async () => {
    const { send, socketPath } = await boot(makeDoubles())
    const first = watcher(socketPath)
    const second = watcher(socketPath)
    await until(() => first.lines.length === 1 && second.lines.length === 1)
    await send('volume', '10')
    await until(() => first.lines.length === 2 && second.lines.length === 2)
    assert.equal(second.lines[1].status.volume, 10)
  })
})

/**
 * Serves the stream cases on a local port. `seen` records each request; `live` counts the bytes of the endless body.
 * Routes: /live (icy stream), /redirect (302 to /live), /list.m3u (one line, /live), /file.mp3 (audio with a length), /missing (404), /hang (no answer).
 */
async function streamServer() {
  /** @type {Array<{ url: string | undefined, agent: string | undefined }>} */
  const seen = []
  const live = { bytes: 0, closed: false }
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, agent: req.headers['user-agent'] })
    const host = `http://${req.headers.host}`
    if (req.url === '/live') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'icy-name': 'Test FM', 'icy-br': '128' })
      const pump = setInterval(() => {
        live.bytes += 1024
        res.write(Buffer.alloc(1024))
      }, 5)
      res.on('close', () => {
        clearInterval(pump)
        live.closed = true
      })
    } else if (req.url === '/redirect') res.writeHead(302, { Location: '/live' }).end()
    else if (req.url === '/list.m3u') res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }).end(`${host}/live\n`)
    else if (req.url === '/lengthless.m3u') res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }).end(`${host}/file.mp3\n`)
    else if (req.url === '/known.m3u') res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }).end(`#EXTINF:113,Known\n${host}/live\n`)
    else if (req.url === '/file.mp3') res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': 10 }).end(Buffer.alloc(10))
    else if (req.url === '/hang.m3u') res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }).end(`${host}/hang\n`)
    else if (req.url === '/hang') return
    else if (req.url === '/missing.m3u') res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }).end(`${host}/missing\n`)
    else res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = /** @type {any} */ (server.address())
  return { base: `http://127.0.0.1:${port}`, seen, live }
}

describe('direct stream urls', () => {
  test('a bare stream url is one live entry', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    const { status } = await send('playlist', `${web.base}/live`)
    assert.equal(status.error, null)
    assert.equal(status.source.tracks, 1)
    assert.equal(status.source.title, 'Test FM')
    const played = (await send('play')).status
    assert.equal(played.track.isLive, true)
    assert.equal(played.track.title, 'Test FM')
    await until(() => web.live.closed)
    assert.ok(web.live.bytes <= 65_536, `body bytes sent: ${web.live.bytes}`)
  })

  test('a bare stream url follows a redirect', async () => {
    const web = await streamServer()
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('playlist', `${web.base}/redirect`)
    await send('play')
    assert.equal(doubles.calls.startTrack[0].source, `${web.base}/live`)
    assert.equal(doubles.calls.startTrack[0].isLive, true)
  })

  test('an entry with no length is probed and found live', async () => {
    const web = await streamServer()
    const doubles = makeDoubles()
    const { send } = await boot(doubles)
    await send('playlist', `${web.base}/list.m3u`)
    const { status } = await send('play')
    assert.equal(status.track.isLive, true)
    assert.equal(status.track.title, 'Test FM')
    assert.equal(doubles.calls.startTrack[0].isLive, true)
  })

  test('a file entry with no length stays a file', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    await send('playlist', `${web.base}/lengthless.m3u`)
    const { status } = await send('play')
    assert.equal(status.track.isLive, false)
    assert.equal(status.track.title, 'file.mp3')
  })

  test('an entry with a length is not probed', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    await send('playlist', `${web.base}/known.m3u`)
    const { status } = await send('play')
    assert.equal(status.track.isLive, false)
    assert.deepEqual(web.seen.map((r) => r.url), ['/known.m3u'])
  })

  test('a failed probe keeps the entry a file', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    await send('playlist', `${web.base}/missing.m3u`)
    const { status } = await send('play')
    assert.equal(status.track.isLive, false)
    assert.equal(status.error, null)
    assert.equal(status.state, 'playing')
  })

  test('a probe that times out keeps the entry a file', { timeout: 15_000 }, async () => {
    const web = await streamServer()
    const { socketPath, send } = await boot(makeDoubles())
    await send('playlist', `${web.base}/hang.m3u`)
    const reply = /** @type {any} */ (await askDaemon(socketPath, 'play', [], 9000))
    assert.equal(reply.down, false)
    assert.equal(reply.status.track.isLive, false)
    assert.equal(reply.status.error, null)
    assert.equal(reply.status.state, 'playing')
  })

  test('a local playlist is not probed', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    await send('play')
    assert.deepEqual(web.seen, [])
  })

  test('probes name the player', async () => {
    const web = await streamServer()
    const { send } = await boot(makeDoubles())
    await send('playlist', `${web.base}/live`)
    await send('playlist', `${web.base}/list.m3u`)
    await send('play')
    assert.deepEqual(web.seen.map((r) => r.url), ['/live', '/list.m3u', '/live'])
    assert.deepEqual([...new Set(web.seen.map((r) => r.agent))], ['test/0'])
  })

  test('a probed live entry resumes with no seek', async () => {
    const web = await streamServer()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-live-'))
    const log = path.join(dir, 'log.jsonl')
    for (const name of ['ffmpeg', 'ffplay']) fs.symlinkSync(path.join(TESTDATA, `fake-${name}.mjs`), path.join(dir, name))
    process.env.FAKE_FF_LOG = log
    process.env.FAKE_FF_FOREVER = '1'
    cleanups.push(() => {
      delete process.env.FAKE_FF_LOG
      delete process.env.FAKE_FF_FOREVER
    })
    let skew = 0
    const now = () => performance.now() + skew
    const doubles = makeDoubles({ detectResult: { bins: { ffmpeg: path.join(dir, 'ffmpeg'), ffplay: path.join(dir, 'ffplay') } } })
    doubles.deps.startTrack = (/** @type {any} */ opts) => startTrack({ ...opts, now })
    const { send } = await boot(doubles)
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const starts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((l) => l.p === 'ffmpeg' && l.ev === 'start')
    await send('playlist', `${web.base}/list.m3u`)
    await send('play')
    await until(() => starts().length === 1)
    await sleep(500)
    await send('pause')
    skew += 31_000
    await send('play')
    await until(() => starts().length === 2)
    assert.equal(starts()[1].ss, null)
  })
})

describe('a daemon and its socket path', () => {
  /** Replaces the socket file at the path of the daemon with a socket of the test. @param {string} socketPath */
  async function takePath(socketPath) {
    fs.rmSync(socketPath)
    const taken = net.createServer()
    await new Promise((resolve) => taken.listen(socketPath, () => resolve(undefined)))
    cleanups.push(() => void taken.close())
  }

  test('a daemon whose path was taken stops itself', async () => {
    const { daemon, socketPath } = await boot(makeDoubles())
    await takePath(socketPath)
    const stopped = await Promise.race([daemon.closed.then(() => true), sleep(3000).then(() => false)])
    assert.equal(stopped, true, 'daemon stops within 3000 ms')
    assert.equal(fs.existsSync(socketPath), true, 'the other socket stays')
  })

  test('a stopping daemon removes only its own socket and lock', async () => {
    const { daemon, socketPath, tmp } = await boot(makeDoubles())
    const lock = path.join(tmp, 'music', 'daemon.lock')
    await takePath(socketPath)
    fs.writeFileSync(lock, '1')
    await daemon.close()
    await daemon.closed
    assert.equal(fs.existsSync(socketPath), true, 'the other socket stays')
    assert.equal(fs.readFileSync(lock, 'utf8'), '1', 'the lock of another pid stays')
  })

  test('a normal stop removes the socket and the lock', async () => {
    const { daemon, socketPath, tmp } = await boot(makeDoubles())
    await daemon.close()
    assert.equal(fs.existsSync(socketPath), false)
    assert.equal(fs.existsSync(path.join(tmp, 'music', 'daemon.lock')), false)
  })
})
