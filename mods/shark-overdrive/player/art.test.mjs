// @ts-check
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { artFor } from './art.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const UA = 'shark-overdrive-music/0.0.0-test'
const URL_A = 'https://purrplecat-audio.pages.dev/audio/alb/01-song.mp3'
const root = mkdtempSync(join(tmpdir(), 'p2b-art-'))
let counter = 0
/** @type {import('node:http').Server} */
let server
let coverBase = ''
let coverStatus = 200
/** @type {Array<{ url?: string, agent?: string }>} */
const requests = []

before(async () => {
  server = createServer((req, res) => {
    requests.push({ url: req.url, agent: req.headers['user-agent'] })
    res.statusCode = coverStatus
    res.end('webp-bytes')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  coverBase = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/covers/`
})
after(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
  for (const k of ['FAKE_FF_LOG', 'FAKE_FF_ART_FAIL']) delete process.env[k]
})

/** One case: its own folder, a log of the fake ffmpeg, and the failure mode of the fake. */
function setup(artFail = '') {
  const dir = join(root, `case-${counter++}`)
  mkdirSync(dir, { recursive: true })
  const log = join(dir, 'log.jsonl')
  process.env.FAKE_FF_LOG = log
  if (artFail) process.env.FAKE_FF_ART_FAIL = artFail
  else delete process.env.FAKE_FF_ART_FAIL
  requests.length = 0
  coverStatus = 200
  const run = (/** @type {string} */ url, input = 'embedded.mp3') =>
    artFor({
      bins: { ffmpeg: join(here, 'testdata', 'fake-ffmpeg.mjs'), ffplay: '/unused' },
      artDir: join(dir, 'art'),
      url,
      input,
      coverBase,
      userAgent: UA,
    })
  const runs = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  return { dir, run, runs }
}

test('embedded cover shown', async () => {
  const t = setup()
  const art = await t.run(URL_A)
  assert.ok(art)
  assert.equal(art.album, 'alb')
  assert.ok(existsSync(art.png) && existsSync(art.rgba))
  assert.equal(statSync(art.rgba).size, 512)
  assert.ok(t.runs().some((r) => r.out === art.rgba && r.vf === 'scale=16:8:flags=area'))
  assert.equal('grid' in art, false)
  assert.equal(t.runs().length, 2)
  assert.deepEqual(await t.run(URL_A), art)
  assert.equal(t.runs().length, 2)
  assert.equal(requests.length, 0)
})

test('an rgba file of the old size is made again', async () => {
  const t = setup()
  const first = await t.run(URL_A)
  assert.ok(first)
  writeFileSync(first.rgba, Buffer.alloc(256))
  const art = await t.run(URL_A)
  assert.ok(art)
  assert.equal(statSync(art.rgba).size, 512)
  assert.equal(t.runs().length, 4)
})

test('site cover fallback', async () => {
  const t = setup('embedded')
  const art = await t.run(URL_A)
  assert.ok(art)
  assert.deepEqual(requests.map((r) => r.url), ['/covers/alb-96.webp'])
  assert.ok(existsSync(join(t.dir, 'art', 'alb-96.webp')))
  assert.deepEqual(t.runs().slice(-2).map((r) => r.input.endsWith('alb-96.webp')), [true, true])
})

test('cover failure is silent', async () => {
  const t = setup('all')
  assert.equal(await t.run(URL_A), null)
  assert.equal(t.runs().length, 2)
  const other = setup('all')
  assert.equal(await other.run('https://other.example/a.mp3'), null)
  const noCover = setup('embedded')
  coverStatus = 404
  assert.equal(await noCover.run(URL_A), null)
  assert.equal(existsSync(join(noCover.dir, 'art', 'alb.png')), false)
})

test('another host uses a hash key and no site cover', async () => {
  const t = setup()
  const art = await t.run('https://other.example/a.mp3')
  assert.ok(art)
  assert.match(art.album, /^[0-9a-f]{12}$/)
  assert.equal(requests.length, 0)
})

test('downloads name the player', async () => {
  const t = setup('embedded')
  await t.run(URL_A)
  assert.deepEqual(requests.map((r) => r.agent), [UA])
})

test('a missing ffmpeg gives null', async () => {
  const dir = join(root, 'no-ffmpeg')
  const art = await artFor({ bins: { ffmpeg: join(dir, 'nope'), ffplay: '/unused' }, artDir: join(dir, 'art'), url: 'https://x.example/a.mp3', input: 'x', coverBase, userAgent: UA })
  assert.equal(art, null)
})
