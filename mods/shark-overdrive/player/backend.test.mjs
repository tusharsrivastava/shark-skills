// @ts-check
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { detect, startTrack } from './backend.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const FAKE_FFMPEG = join(here, 'testdata', 'fake-ffmpeg.mjs')
const FAKE_FFPLAY = join(here, 'testdata', 'fake-ffplay.mjs')
const HOST = join(here, 'testdata', 'host.mjs')

const root = mkdtempSync(join(tmpdir(), 'p2b-backend-'))
let counter = 0
after(() => rmSync(root, { recursive: true, force: true }))

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const readLog = (/** @type {string} */ path) =>
  existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
async function waitFor(/** @type {() => unknown} */ cond, ms = 3000) {
  const end = Date.now() + ms
  let value = cond()
  while (!value && Date.now() < end) {
    await sleep(20)
    value = cond()
  }
  return value
}

/** One case: its own folder, log file, fake bin dir and env for the fake programs. */
function setup(env = {}) {
  const dir = join(root, `case-${counter++}`)
  const bin = join(dir, 'bin')
  mkdirSync(bin, { recursive: true })
  symlinkSync(FAKE_FFMPEG, join(bin, 'ffmpeg'))
  symlinkSync(FAKE_FFPLAY, join(bin, 'ffplay'))
  const log = join(dir, 'log.jsonl')
  const fullEnv = { FAKE_FF_LOG: log, ...env }
  for (const [k, v] of Object.entries(fullEnv)) process.env[k] = v
  return {
    bin,
    log,
    bins: { ffmpeg: join(bin, 'ffmpeg'), ffplay: join(bin, 'ffplay') },
    reads: () => readLog(log).filter((l) => l.p === 'ffplay' && l.ev === 'read'),
    starts: (/** @type {string} */ p) => readLog(log).filter((l) => l.p === p && l.ev === 'start'),
    cleanEnv: () => Object.keys(fullEnv).forEach((k) => delete process.env[k]),
  }
}

const total = (/** @type {{ n: number }[]} */ reads) => reads.reduce((a, r) => a + r.n, 0)
const isAudio = (/** @type {{ min: number, max: number }} */ r) => r.min !== 0 || r.max !== 0

test('detect names the missing tool', () => {
  const dir = join(root, 'detect')
  mkdirSync(dir, { recursive: true })
  assert.deepEqual(detect(dir, 'linux'), { missing: ['ffmpeg', 'ffplay'] })
  symlinkSync(FAKE_FFMPEG, join(dir, 'ffmpeg'))
  assert.deepEqual(detect(`/nonexistent:${dir}`, 'linux'), { missing: ['ffplay'] })
  symlinkSync(FAKE_FFPLAY, join(dir, 'ffplay'))
  assert.deepEqual(detect(`/nonexistent:${dir}`, 'linux'), {
    bins: { ffmpeg: join(dir, 'ffmpeg'), ffplay: join(dir, 'ffplay') },
  })
})

test('pause stops writes and the clock', async () => {
  const t = setup({ FAKE_FF_SECONDS: '10' })
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: () => {} })
  try {
    await waitFor(() => total(t.reads()) > 0)
    await sleep(500)
    handle.pause()
    const pausedAt = handle.positionSec()
    const pausedAtMs = Date.now()
    await sleep(200)
    const bytesAtPause = total(t.reads())
    await sleep(2000)
    assert.deepEqual(t.reads().filter((r) => r.t > pausedAtMs + 200 && isAudio(r)), [])
    assert.ok(Math.abs(handle.positionSec() - pausedAt) < 0.05)
    handle.resume()
    await sleep(500)
    assert.ok(total(t.reads()) > bytesAtPause)
    assert.ok(handle.positionSec() > pausedAt)
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

/** Plays 1 s, pauses 2 s, plays 1 s, and returns the reads with the two switch times. */
async function playPausePlay() {
  const t = setup({ FAKE_FF_SECONDS: '10' })
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: () => {} })
  try {
    await waitFor(() => total(t.reads()) > 0)
    await sleep(1000)
    handle.pause()
    const pausedAt = Date.now()
    await sleep(2000)
    handle.resume()
    const resumedAt = Date.now()
    await sleep(1000)
    return { reads: t.reads(), pausedAt, resumedAt }
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
}

test('a pause feeds silence', async () => {
  const { reads, pausedAt, resumedAt } = await playPausePlay()
  const inPause = reads.filter((r) => r.t > pausedAt + 600 && r.t < resumedAt)
  assert.ok(inPause.length > 0)
  assert.deepEqual(inPause.filter(isAudio), [])
  const perSec = total(inPause) / ((resumedAt - pausedAt - 600) / 1000)
  assert.ok(perSec > 0.8 * 176_400 && perSec < 1.2 * 176_400, `${perSec} B/s in the pause`)
})

test('music returns after a short pause', async () => {
  const { reads, resumedAt } = await playPausePlay()
  assert.ok(reads.some((r) => r.t >= resumedAt && r.t <= resumedAt + 600 && isAudio(r)))
})

test('output pacing holds through a pause', async () => {
  const { reads } = await playPausePlay()
  const t0 = reads[0].t
  let sofar = 0
  for (const r of reads) {
    sofar += r.n
    assert.ok(sofar <= 176_400 * ((r.t - t0) / 1000 + 0.4) + 65_536, `read at ${r.t - t0} ms holds ${sofar} bytes`)
  }
})

test('no silence before the first audio', async () => {
  const t = setup({ FAKE_FF_SECONDS: '10' })
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: () => {} })
  try {
    handle.pause()
    await sleep(600)
    assert.equal(total(t.reads()), 0)
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

test('no silence after stop', async () => {
  const t = setup({ FAKE_FF_SECONDS: '10' })
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: () => {} })
  await waitFor(() => total(t.reads()) > 0)
  handle.pause()
  await handle.stop()
  const bytes = total(t.reads())
  await sleep(300)
  assert.equal(total(t.reads()), bytes)
  t.cleanEnv()
})

test('no silence after the end', async () => {
  const t = setup({ FAKE_FF_SECONDS: '1' })
  const end = await new Promise((resolve) => {
    startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: resolve })
  })
  await sleep(300)
  t.cleanEnv()
  assert.deepEqual(end, { kind: 'ended' })
  assert.equal(total(t.reads()), 176_400)
})

test('volume scales what ffplay gets', async () => {
  const t = setup({ FAKE_FF_SECONDS: '3', FAKE_FF_SAMPLE: '12000' })
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: () => {} })
  try {
    handle.setVolume(50)
    await waitFor(() => total(t.reads()) > 0)
    await sleep(300)
    const reads = t.reads()
    assert.ok(reads.length > 0)
    for (const r of reads) assert.deepEqual([r.min, r.max], [6000, 6000])
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

test('pacing holds the lead', { timeout: 20_000 }, async () => {
  const t = setup({ FAKE_FF_SECONDS: '5' })
  const end = await new Promise((resolve) => {
    startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: resolve })
  })
  t.cleanEnv()
  assert.deepEqual(end, { kind: 'ended' })
  const reads = t.reads()
  assert.equal(total(reads), 5 * 176_400)
  const t0 = reads[0].t
  let sofar = 0
  for (const r of reads) {
    sofar += r.n
    assert.ok(sofar <= 176_400 * ((r.t - t0) / 1000 + 0.4) + 65_536, `read at ${r.t - t0} ms holds ${sofar} bytes`)
  }
})

test('stop ends both children', async () => {
  const t = setup({ FAKE_FF_FOREVER: '1' })
  let ended = 0
  const handle = startTrack({ bins: t.bins, source: 'x.mp3', isLive: true, volume: 100, onEnd: () => ended++ })
  await waitFor(() => t.starts('ffmpeg').length && t.starts('ffplay').length)
  const pids = [t.starts('ffmpeg')[0].pid, t.starts('ffplay')[0].pid]
  const began = Date.now()
  const first = handle.stop()
  assert.equal(handle.stop(), first)
  await first
  assert.ok(Date.now() - began < 1000)
  assert.deepEqual(pids.map(alive), [false, false])
  await sleep(300)
  assert.equal(ended, 0)
  t.cleanEnv()
})

test('live reconnects on resume', async () => {
  const t = setup({ FAKE_FF_FOREVER: '1' })
  const handle = startTrack({ bins: t.bins, source: 'http://x/live', isLive: true, volume: 100, onEnd: () => {} })
  try {
    await waitFor(() => total(t.reads()) > 0)
    handle.pause()
    handle.resume()
    await waitFor(() => t.starts('ffmpeg').length === 2)
    await sleep(300)
    assert.equal(t.starts('ffmpeg').length, 2)
    assert.equal(t.starts('ffplay').length, 1)
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

test('a long pause starts both children again at the position', async () => {
  const t = setup({ FAKE_FF_FOREVER: '1' })
  let skew = 0
  const now = () => performance.now() + skew
  const handle = startTrack({ bins: t.bins, source: 'song.mp3', isLive: false, volume: 100, onEnd: () => {}, now })
  try {
    await waitFor(() => total(t.reads()) > 0)
    await sleep(500)
    handle.pause()
    const at = handle.positionSec()
    const [oldPlayer] = t.starts('ffplay')
    const [oldDecoder] = t.starts('ffmpeg')
    skew += 31_000
    handle.resume()
    const resumedAt = handle.positionSec()
    await waitFor(() => t.starts('ffmpeg').length === 2 && t.starts('ffplay').length === 2)
    assert.ok(Math.abs(Number(t.starts('ffmpeg')[1].ss) - at) < 0.01)
    assert.equal(t.starts('ffmpeg')[0].ss, null)
    await waitFor(() => !alive(oldPlayer.pid) && !alive(oldDecoder.pid))
    assert.ok(Math.abs(resumedAt - at) < 0.05)
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

test('a short pause keeps both children', async () => {
  const t = setup({ FAKE_FF_FOREVER: '1' })
  const handle = startTrack({ bins: t.bins, source: 'song.mp3', isLive: false, volume: 100, onEnd: () => {} })
  try {
    await waitFor(() => total(t.reads()) > 0)
    handle.pause()
    handle.resume()
    await sleep(300)
    assert.equal(t.starts('ffmpeg').length, 1)
    assert.equal(t.starts('ffplay').length, 1)
  } finally {
    await handle.stop()
    t.cleanEnv()
  }
})

test('spawn failure ends as failed', async () => {
  const t = setup()
  const ends = []
  const bins = { ffmpeg: join(root, 'does-not-exist'), ffplay: t.bins.ffplay }
  const handle = startTrack({ bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: (e) => ends.push(e) })
  await waitFor(() => ends.length)
  await sleep(300)
  assert.deepEqual(ends, [{ kind: 'failed', child: 'ffmpeg', code: null, signal: null }])
  const ffplayPid = t.starts('ffplay')[0]?.pid
  if (ffplayPid) assert.equal(alive(ffplayPid), false)
  await handle.stop()
  t.cleanEnv()
})

for (const [name, env] of /** @type {[string, Record<string, string>][]} */ ([
  ['', {}],
  [' before ffplay is up', { FAKE_FF_SECONDS: '0', FAKE_FFPLAY_START_DELAY_MS: '1500' }],
])) test(`a non-zero decoder exit${name} ends as failed and stops ffplay`, async () => {
  const t = setup({ FAKE_FF_SECONDS: '1', FAKE_FF_DECODE_EXIT: '1', ...env })
  const end = await new Promise((resolve) => {
    startTrack({ bins: t.bins, source: 'x.mp3', isLive: false, volume: 100, onEnd: resolve })
  })
  assert.deepEqual(end, { kind: 'failed', child: 'ffmpeg', code: 1, signal: null })
  await sleep(Number(env.FAKE_FFPLAY_START_DELAY_MS ?? 0) + 300)
  assert.deepEqual(t.starts('ffplay').filter((s) => alive(s.pid)), [])
  t.cleanEnv()
})

test('children end with their holder', async () => {
  const t = setup({ FAKE_FF_FOREVER: '1' })
  const host = spawn(process.execPath, [HOST, t.bins.ffmpeg, t.bins.ffplay, 'http://x/live'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: process.env,
  })
  await new Promise((resolve) => host.stdout.once('data', resolve))
  await waitFor(() => t.starts('ffmpeg').length && t.starts('ffplay').length)
  const pids = [t.starts('ffmpeg')[0].pid, t.starts('ffplay')[0].pid]
  assert.deepEqual(pids.map(alive), [true, true])
  host.kill('SIGKILL')
  const gone = await waitFor(() => pids.every((p) => !alive(p)), 2000)
  t.cleanEnv()
  assert.ok(gone)
})
