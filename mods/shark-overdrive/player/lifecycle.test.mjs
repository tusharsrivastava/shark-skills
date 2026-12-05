// @ts-check
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLAYER = path.join(HERE, 'player.mjs')
const THREE = path.join(HERE, 'testdata', 'three.m3u')

/** @type {Array<() => Promise<void> | void>} */
const cleanups = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** @param {() => boolean} check @param {number} ms */
async function until(check, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await sleep(25)
  }
  return check()
}

/** Makes a data folder, an env without any real plugin data, and a way to run the CLI. */
function world(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-l-'))
  const music = path.join(dataDir, 'music')
  /** @type {number[]} */
  const helpers = []
  const lockPid = () => Number.parseInt(fs.readFileSync(path.join(music, 'daemon.lock'), 'utf8'), 10)

  /** @param {string[]} args @param {Record<string, string>} [env] */
  const cli = (args, env = {}) =>
    new Promise((/** @type {(r: { code: number | null, stdout: string, stderr: string }) => void} */ resolve) => {
      const child = spawn(process.execPath, [PLAYER, ...args], {
        env: { PATH: process.env.PATH ?? '', TMPDIR: os.tmpdir(), CLAUDE_PLUGIN_DATA: dataDir, SHARK_MUSIC_PRUNE_MS: '15000', ...extraEnv, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      const limit = setTimeout(() => child.kill('SIGKILL'), 20_000)
      child.on('close', (code) => {
        clearTimeout(limit)
        resolve({ code, stdout, stderr })
      })
    })

  const claude = () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    helpers.push(/** @type {number} */ (child.pid))
    return /** @type {number} */ (child.pid)
  }

  /** @param {number} pid */
  const ensure = (pid) => cli(['ensure', '--playlist', THREE, '--cache', 'off'], { CLAUDE_PID: String(pid), CLAUDE_CODE_SESSION_ID: `s-${pid}` })

  cleanups.push(async () => {
    await cli(['send', 'quit'])
    try {
      if (alive(lockPid())) process.kill(lockPid(), 'SIGKILL')
    } catch {}
    for (const pid of helpers) if (alive(pid)) process.kill(pid, 'SIGKILL')
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  return { dataDir, music, cli, claude, ensure, lockPid }
}

describe('CLI lifecycle with real processes', () => {
  test('two launchers one daemon', async () => {
    const w = world()
    const [a, b] = [w.claude(), w.claude()]
    const [ra, rb] = await Promise.all([w.ensure(a), w.ensure(b)])
    assert.equal(ra.code, 0, ra.stderr)
    assert.equal(rb.code, 0, rb.stderr)
    const status = await w.cli(['status', '--json'])
    assert.equal(JSON.parse(status.stdout).sessions, 2)
  })

  test('stale socket recovers', async () => {
    const w = world()
    const a = w.claude()
    assert.equal((await w.ensure(a)).code, 0)
    const oldDaemon = w.lockPid()
    process.kill(oldDaemon, 'SIGKILL')
    assert.ok(await until(() => !alive(oldDaemon), 2000))
    const started = Date.now()
    const again = await w.ensure(a)
    assert.equal(again.code, 0, again.stderr)
    assert.ok(Date.now() - started < 4000, 'within 4 s')
    assert.notEqual(w.lockPid(), oldDaemon)
    assert.equal(JSON.parse((await w.cli(['status', '--json'])).stdout).v, 1)
  })

  test('last leave stops the daemon', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a)
    const daemon = w.lockPid()
    const left = await w.cli(['send', 'leave', String(a)])
    assert.equal(left.code, 0, left.stderr)
    assert.ok(await until(() => !alive(daemon), 2000), 'daemon exits within 2 s')
    assert.equal(fs.existsSync(path.join(w.music, 'daemon.lock')), false)
    assert.equal((await w.cli(['status', '--json'])).code, 3)
  })

  test('crash is pruned', async () => {
    const w = world({ SHARK_MUSIC_PRUNE_MS: '300' })
    const a = w.claude()
    await w.ensure(a)
    const daemon = w.lockPid()
    process.kill(a, 'SIGKILL')
    assert.ok(await until(() => !alive(daemon), 1500), 'daemon exits within 1.5 s')
  })

  test('volume clamps and persists', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a)
    const volume = async (/** @type {string} */ n) => JSON.parse((await w.cli(['send', 'volume', n])).stdout).volume
    assert.equal(await volume('150'), 100)
    assert.equal(await volume('-5'), 0)
    assert.equal(await volume('150'), 100)
    const daemon = w.lockPid()
    await w.cli(['send', 'quit'])
    assert.ok(await until(() => !alive(daemon), 3000))
    const restarted = await w.ensure(a)
    assert.equal(JSON.parse(restarted.stdout).volume, 100)
  })

  test('join of a known pid counts once', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a)
    const again = await w.cli(['send', 'join', String(a), 'other-session'])
    assert.equal(JSON.parse(again.stdout).sessions, 1)
  })

  test('bad command exits 2 without a connect', async () => {
    const w = world()
    for (const args of [['send', 'fly'], ['send', 'volume', 'x'], ['status'], ['fly'], ['send', 'join', '0', 's'], ['send', 'playlist', 'rel.m3u']]) {
      const r = await w.cli(args)
      assert.equal(r.code, 2, args.join(' '))
      assert.equal(r.stdout, '')
      assert.equal(r.stderr.trim().split('\n').length, 1, 'one usage line')
    }
  })

  test('no daemon exits 3', async () => {
    const w = world()
    for (const args of [['send', 'play'], ['status', '--json']]) {
      const r = await w.cli(args)
      assert.equal(r.code, 3, args.join(' '))
      assert.equal(r.stdout, '')
    }
  })

  test('leave with no daemon exits 3 and starts nothing', async () => {
    const w = world()
    const r = await w.cli(['send', 'leave', String(w.claude())])
    assert.equal(r.code, 3)
    assert.equal(r.stdout, '')
    assert.equal(fs.existsSync(path.join(w.music, 'daemon.lock')), false)
    await sleep(300)
    assert.equal((await w.cli(['status', '--json'])).code, 3, 'still no daemon')
  })

  test('status json v1 has every field', async () => {
    const w = world()
    await w.ensure(w.claude())
    const r = await w.cli(['status', '--json'])
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout.trim().split('\n').length, 1)
    const s = JSON.parse(r.stdout)
    assert.deepEqual(Object.keys(s).sort(), ['art', 'credit', 'error', 'shuffle', 'sessions', 'source', 'state', 'track', 'v', 'volume'].sort())
    assert.equal(s.v, 1)
    assert.ok(['idle', 'playing', 'paused'].includes(s.state))
    assert.equal(typeof s.sessions, 'number')
    assert.equal(typeof s.volume, 'number')
    assert.equal(typeof s.shuffle, 'boolean')
    assert.deepEqual(Object.keys(s.source).sort(), ['id', 'kind', 'title', 'tracks'])
  })

  test('ensure without a pid exits 2', async () => {
    const w = world()
    const r = await w.cli(['ensure', '--playlist', THREE, '--cache', 'off'])
    assert.equal(r.code, 2)
    assert.equal(r.stdout, '')
    assert.equal(fs.existsSync(path.join(w.music, 'daemon.lock')), false)
    assert.equal(fs.existsSync(path.join(w.music, 'state.json')), false)
    assert.equal((await w.cli(['status', '--json'])).code, 3, 'no daemon was started')
  })

  test('ensure sends the playlist setting to a running daemon', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a)
    const lofi = path.join(HERE, 'testdata', 'lofi.m3u8')
    const again = await w.cli(['ensure', '--playlist', lofi, '--cache', 'off'], { CLAUDE_PID: String(a), CLAUDE_CODE_SESSION_ID: 'again' })
    const status = JSON.parse(again.stdout)
    assert.equal(status.source.id, lofi)
    assert.equal(status.source.tracks, 2)
  })

  test('a new daemon is idle', async () => {
    const w = world()
    const r = await w.ensure(w.claude())
    const s = JSON.parse(r.stdout)
    assert.equal(s.state, 'idle')
    assert.equal(s.track, null)
  })
})

describe('watch and play with real processes', () => {
  test('watch with no daemon exits 3', async () => {
    const w = world()
    const r = await w.cli(['watch'])
    assert.equal(r.code, 3)
    assert.equal(r.stdout, '')
    assert.equal(fs.existsSync(path.join(w.music, 'daemon.lock')), false, 'watch starts no daemon')
  })

  test('play starts the daemon and plays', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-bin-'))
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffmpeg.mjs'), path.join(bin, 'ffmpeg'))
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffplay.mjs'), path.join(bin, 'ffplay'))
    cleanups.push(() => fs.rmSync(bin, { recursive: true, force: true }))
    const w = world({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_FF_FOREVER: '1' })
    const a = w.claude()
    const r = await w.cli(['play', '--playlist', THREE, '--cache', 'off'], { CLAUDE_PID: String(a), CLAUDE_CODE_SESSION_ID: `s-${a}` })
    assert.equal(r.code, 0, r.stderr)
    const status = JSON.parse(r.stdout)
    assert.equal(status.v, 1)
    assert.equal(status.state, 'playing')
    assert.equal(status.sessions, 1)
  })
})
