// @ts-check
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import { socketPath } from './paths.mjs'
import { clearStale, retire } from './player.mjs'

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

/** @param {string} playlist @returns {number[]} The pids of the `serve` processes that run with this playlist path. */
function daemonPids(playlist) {
  try {
    return execFileSync('pgrep', ['-f', `player.mjs serve --playlist ${playlist}`], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)
  } catch {
    return []
  }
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
  const ensure = (pid, env = {}) => cli(['ensure', '--playlist', THREE, '--cache', 'off'], { CLAUDE_PID: String(pid), CLAUDE_CODE_SESSION_ID: `s-${pid}`, ...env })

  /** Listens on the daemon socket with a double: `reply` is the JSON line for each command; a quit ends it when `quits` is set. */
  const double = (/** @type {object} */ reply, quits = true) =>
    new Promise((/** @type {(stop: () => void) => void} */ resolve) => {
      const socket = socketPath({ dataDir, uid: os.userInfo().uid, tmpdir: os.tmpdir(), platform: process.platform })
      const server = net.createServer((sock) => {
        sock.on('error', () => {})
        sock.once('data', (chunk) => {
          const closing = quits && String(chunk).includes('"quit"')
          sock.end(`${JSON.stringify(reply)}\n`, () => closing && server.close())
        })
      })
      server.listen(socket, () => {
        const stop = () => server.close()
        cleanups.push(stop)
        resolve(stop)
      })
    })

  cleanups.push(async () => {
    let daemon = 0
    try {
      daemon = lockPid()
    } catch {}
    await cli(['send', 'quit'])
    if (daemon && daemon !== process.pid && !(await until(() => !alive(daemon), 2000))) {
      process.kill(daemon, 'SIGKILL')
      await until(() => !alive(daemon), 2000)
    }
    for (const pid of helpers) if (alive(pid)) process.kill(pid, 'SIGKILL')
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 })
  })
  return { dataDir, music, cli, claude, ensure, lockPid, double }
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
    assert.deepEqual(Object.keys(s).sort(), ['art', 'build', 'credit', 'error', 'shuffle', 'sessions', 'source', 'state', 'track', 'v', 'volume'].sort())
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

const OLD_STATUS = { ok: true, status: { v: 1, state: 'idle', sessions: 0, volume: 50 } }

describe('a daemon of another build', () => {
  /** @param {ReturnType<typeof world>} w */
  const buildOf = async (w) => JSON.parse((await w.cli(['status', '--json'])).stdout).build

  test('ensure replaces a daemon of another build', async () => {
    const w = world()
    const [a, b] = [w.claude(), w.claude()]
    assert.equal((await w.ensure(a, { SHARK_MUSIC_BUILD: 'old' })).code, 0)
    const oldDaemon = w.lockPid()
    const r = await w.ensure(b, { SHARK_MUSIC_BUILD: 'new' })
    assert.equal(r.code, 0, r.stderr)
    assert.ok(await until(() => !alive(oldDaemon), 2000), 'old daemon ends')
    assert.notEqual(w.lockPid(), oldDaemon)
    const status = JSON.parse((await w.cli(['status', '--json'])).stdout)
    assert.equal(status.build, 'new')
    assert.equal(status.sessions, 2)
  })

  test('ensure keeps a daemon of the same build', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a, { SHARK_MUSIC_BUILD: 'same' })
    const daemon = w.lockPid()
    assert.equal((await w.ensure(a, { SHARK_MUSIC_BUILD: 'same' })).code, 0)
    assert.equal(w.lockPid(), daemon)
    assert.ok(alive(daemon))
  })

  test('a quit that names the build of the daemon leaves it running', async () => {
    const w = world()
    await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'new' })
    const daemon = w.lockPid()
    const r = await w.cli(['send', 'quit', 'new'], { SHARK_MUSIC_BUILD: 'new' })
    assert.equal(r.code, 0, r.stderr)
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(alive(daemon), true)
    assert.equal(w.lockPid(), daemon)
  })

  test('a quit that names another build stops the daemon', async () => {
    const w = world()
    await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'old' })
    const daemon = w.lockPid()
    await w.cli(['send', 'quit', 'new'], { SHARK_MUSIC_BUILD: 'new' })
    const until = Date.now() + 3000
    while (alive(daemon) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(alive(daemon), false)
  })

  test('a late retire does not stop a new daemon of its own build', async () => {
    const w = world()
    await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'new' })
    const daemon = w.lockPid()
    const socket = socketPath({ dataDir: w.dataDir, uid: os.userInfo().uid, tmpdir: os.tmpdir(), platform: process.platform })
    await retire(socket, path.join(w.music, 'daemon.lock'), 'new')
    assert.equal(alive(daemon), true)
    assert.equal(w.lockPid(), daemon)
  })

  test('a daemon that refuses quit with a build gets a plain quit', async () => {
    const w = world()
    const socket = socketPath({ dataDir: w.dataDir, uid: os.userInfo().uid, tmpdir: os.tmpdir(), platform: process.platform })
    /** @type {string[]} */
    const quits = []
    const server = net.createServer((sock) => {
      sock.on('error', () => {})
      sock.once('data', (chunk) => {
        const request = JSON.parse(String(chunk))
        if (request.cmd === 'quit') quits.push(request.args.join(' '))
        const refused = request.cmd === 'quit' && request.args.length > 0
        const reply = refused ? { ok: false, code: 'bad-command' } : { ok: true, status: OLD_STATUS.status }
        sock.end(`${JSON.stringify(reply)}\n`, () => request.cmd === 'quit' && !refused && server.close())
      })
    })
    await new Promise((resolve) => server.listen(socket, () => resolve(undefined)))
    cleanups.push(() => server.close())
    await retire(socket, path.join(w.music, 'daemon.lock'), 'new')
    assert.deepEqual(quits, ['new', ''])
  })

  test('a daemon with no build is replaced', async () => {
    const w = world()
    await w.double(OLD_STATUS)
    const r = await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'new' })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(await buildOf(w), 'new')
  })

  test('a replacement keeps the volume', async () => {
    const w = world()
    const a = w.claude()
    await w.ensure(a, { SHARK_MUSIC_BUILD: 'old' })
    await w.cli(['send', 'volume', '30'])
    const r = await w.ensure(a, { SHARK_MUSIC_BUILD: 'new' })
    assert.equal(JSON.parse(r.stdout).volume, 30)
    assert.equal(await buildOf(w), 'new')
  })

  test('play replaces a daemon of another build', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-bin-'))
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffmpeg.mjs'), path.join(bin, 'ffmpeg'))
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffplay.mjs'), path.join(bin, 'ffplay'))
    cleanups.push(() => fs.rmSync(bin, { recursive: true, force: true }))
    const w = world({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_FF_FOREVER: '1' })
    const a = w.claude()
    await w.ensure(a, { SHARK_MUSIC_BUILD: 'old' })
    const oldDaemon = w.lockPid()
    const r = await w.cli(['play', '--playlist', THREE, '--cache', 'off'], { CLAUDE_PID: String(a), CLAUDE_CODE_SESSION_ID: `s-${a}`, SHARK_MUSIC_BUILD: 'new' })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).state, 'playing')
    assert.notEqual(w.lockPid(), oldDaemon)
    assert.equal(await buildOf(w), 'new')
  })

  test('two launchers replace an old daemon once', async () => {
    for (let round = 0; round < 5; round++) {
      const w = world()
      const playlist = path.join(w.dataDir, 'three.m3u')
      fs.copyFileSync(THREE, playlist)
      const [a, b, c] = [w.claude(), w.claude(), w.claude()]
      const ensure = (/** @type {number} */ pid, /** @type {string} */ build) => w.cli(['ensure', '--playlist', playlist, '--cache', 'off'], { CLAUDE_PID: String(pid), CLAUDE_CODE_SESSION_ID: `s-${pid}`, SHARK_MUSIC_BUILD: build })
      await ensure(a, 'old')
      const oldDaemon = w.lockPid()
      const [rb, rc] = await Promise.all([ensure(b, 'new'), ensure(c, 'new')])
      assert.equal(rb.code, 0, `round ${round}: ${rb.stderr}`)
      assert.equal(rc.code, 0, `round ${round}: ${rc.stderr}`)
      assert.notEqual(w.lockPid(), oldDaemon)
      assert.ok(await until(() => daemonPids(playlist).length === 1, 3000), `round ${round}: one daemon, found ${daemonPids(playlist)}`)
      const status = JSON.parse((await w.cli(['status', '--json'])).stdout)
      assert.equal(status.build, 'new')
      assert.equal(status.sessions, 3)
    }
  })

  test('a launcher does not remove a live daemon of its build', async () => {
    const w = world()
    assert.equal((await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'new' })).code, 0)
    const daemon = w.lockPid()
    const lock = path.join(w.music, 'daemon.lock')
    const socket = socketPath({ dataDir: w.dataDir, uid: os.userInfo().uid, tmpdir: os.tmpdir(), platform: process.platform })
    fs.writeFileSync(lock, '999999999')
    assert.equal(await clearStale(lock, socket, 'new'), false)
    assert.equal(fs.existsSync(socket), true, 'socket stays')
    assert.equal(fs.existsSync(lock), true, 'lock stays')
    assert.equal(JSON.parse((await w.cli(['status', '--json'])).stdout).build, 'new')
    assert.ok(alive(daemon))
  })

  test('the lock names the daemon', async () => {
    const w = world()
    const playlist = path.join(w.dataDir, 'three.m3u')
    fs.copyFileSync(THREE, playlist)
    const a = w.claude()
    await w.cli(['ensure', '--playlist', playlist, '--cache', 'off'], { CLAUDE_PID: String(a), CLAUDE_CODE_SESSION_ID: 's' })
    assert.deepEqual(daemonPids(playlist), [w.lockPid()])
  })

  test('a daemon that does not quit is replaced', async () => {
    const w = world()
    await w.double(OLD_STATUS, false)
    fs.mkdirSync(w.music, { recursive: true })
    fs.writeFileSync(path.join(w.music, 'daemon.lock'), String(process.pid))
    const r = await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'new' })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(await buildOf(w), 'new')
  })

  test('status does not replace a daemon', async () => {
    const w = world()
    await w.ensure(w.claude(), { SHARK_MUSIC_BUILD: 'old' })
    const daemon = w.lockPid()
    assert.equal((await w.cli(['status', '--json'], { SHARK_MUSIC_BUILD: 'new' })).code, 0)
    assert.equal((await w.cli(['send', 'volume', '20'], { SHARK_MUSIC_BUILD: 'new' })).code, 0)
    assert.equal(w.lockPid(), daemon)
    assert.equal(await buildOf(w), 'old')
  })

  test('watch against an older daemon exits 2', async () => {
    const w = world()
    await w.double({ ok: false, code: 'bad-command' })
    const r = await w.cli(['watch'])
    assert.equal(r.code, 2)
    assert.equal(r.stdout, '')
  })
})
