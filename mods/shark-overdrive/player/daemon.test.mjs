// @ts-check
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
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
