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

/** @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('player end to end with the fake programs', () => {
  test('play pause play', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-e-'))
    const dataDir = path.join(root, 'data')
    const bin = path.join(root, 'bin')
    fs.mkdirSync(bin)
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffmpeg.mjs'), path.join(bin, 'ffmpeg'))
    fs.symlinkSync(path.join(HERE, 'testdata', 'fake-ffplay.mjs'), path.join(bin, 'ffplay'))
    const claude = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, TMPDIR: os.tmpdir(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_FF_FOREVER: '1', CLAUDE_PID: String(claude.pid) }

    /** @param {string[]} args */
    const cli = (args) =>
      new Promise((/** @type {(r: { code: number | null, stdout: string, stderr: string }) => void} */ resolve) => {
        const child = spawn(process.execPath, [PLAYER, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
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
    const lockPid = () => Number.parseInt(fs.readFileSync(path.join(dataDir, 'music', 'daemon.lock'), 'utf8'), 10)
    cleanups.push(async () => {
      await cli(['send', 'quit'])
      try {
        if (alive(lockPid())) process.kill(lockPid(), 'SIGKILL')
      } catch {}
      claude.kill('SIGKILL')
      fs.rmSync(root, { recursive: true, force: true })
    })

    const ensured = await cli(['ensure', '--playlist', THREE, '--cache', 'off'])
    assert.equal(ensured.code, 0, ensured.stderr)
    const state = async (/** @type {string} */ cmd) => JSON.parse((await cli(['send', cmd])).stdout).state
    assert.equal(await state('play'), 'playing')
    assert.equal(await state('pause'), 'paused')
    assert.equal(await state('play'), 'playing')
  })
})
