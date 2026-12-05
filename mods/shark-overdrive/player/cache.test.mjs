// @ts-check
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCache } from './cache.mjs'

const UA = 'shark-overdrive-music/0.0.0-test'
const URL_A = 'https://purrplecat-audio.pages.dev/audio/alb/01-song.mp3'
const BODY = Buffer.alloc(1000, 7)

const root = mkdtempSync(join(tmpdir(), 'p2b-cache-'))
let counter = 0
/** @type {import('node:http').Server} */
let server
let port = 0
/** @type {Array<string | undefined>} */
const seenAgents = []
/** @type {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} */
let handler = (_req, res) => res.end(BODY)

before(async () => {
  server = createServer((req, res) => {
    seenAgents.push(req.headers['user-agent'])
    handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  port = /** @type {import('node:net').AddressInfo} */ (server.address()).port
})
after(() => {
  server.closeAllConnections()
  server.close()
  rmSync(root, { recursive: true, force: true })
})

const toLocal = (/** @type {string | URL | Request} */ _url, /** @type {RequestInit | undefined} */ init) =>
  fetch(`http://127.0.0.1:${port}/file.mp3`, init)

function make(capBytes = 10_000, extra = {}) {
  const dir = join(root, `c${counter++}`, 'cache')
  const lines = /** @type {string[]} */ ([])
  const cache = createCache({ dir, capBytes, userAgent: UA, fetchImpl: toLocal, log: (l) => lines.push(l), ...extra })
  return { dir, lines, cache }
}

test('cache off stores no file', async () => {
  const { dir, cache } = make(0)
  assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'skipped', reason: 'off' })
  assert.equal(cache.sourceFor(URL_A), URL_A)
  assert.deepEqual(readdirSync(dir), [])
})

test('downloads name the player', async () => {
  const { dir, cache } = make()
  seenAgents.length = 0
  const result = await cache.prefetch(URL_A, [])
  assert.deepEqual(result, { kind: 'stored', path: join(dir, 'alb-01-song.mp3') })
  assert.deepEqual(seenAgents, [UA])
  assert.deepEqual(readFileSync(join(dir, 'alb-01-song.mp3')), BODY)
  assert.deepEqual(readdirSync(dir), ['alb-01-song.mp3'])
  assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'skipped', reason: 'present' })
})

test('sourceFor gives the file and refreshes its time', async () => {
  const { dir, cache } = make()
  await cache.prefetch(URL_A, [])
  const path = join(dir, 'alb-01-song.mp3')
  utimesSync(path, 1, 1)
  assert.equal(cache.sourceFor(URL_A), path)
  assert.ok(statSync(path).mtimeMs > 1000)
})

test('other hosts are not cacheable', async () => {
  const { cache } = make()
  assert.deepEqual(await cache.prefetch('https://other.example/a.mp3', []), { kind: 'skipped', reason: 'not-cacheable' })
})

test('a file over the cap is skipped and nothing is kept', async () => {
  const { dir, cache } = make(500)
  assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'skipped', reason: 'too-large' })
  assert.deepEqual(readdirSync(dir), [])
})

test('a bad status fails as network', async () => {
  const { dir, cache, lines } = make()
  handler = (_req, res) => {
    res.statusCode = 404
    res.end()
  }
  try {
    assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'failed', code: 'network' })
  } finally {
    handler = (_req, res) => res.end(BODY)
  }
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(lines.length, 1)
})

test('stalled download fails as network', async () => {
  const { dir, cache } = make(10_000, { idleMs: 200 })
  handler = (_req, res) => {
    res.writeHead(200, { 'content-length': '1000' })
    res.flushHeaders()
  }
  const began = Date.now()
  try {
    assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'failed', code: 'network' })
  } finally {
    handler = (_req, res) => res.end(BODY)
  }
  assert.ok(Date.now() - began < 1000)
  assert.deepEqual(readdirSync(dir), [])
})

test('a second prefetch waits for the first', async () => {
  const { cache } = make()
  const urlB = 'https://purrplecat-audio.pages.dev/audio/alb/02-other.mp3'
  let open = 0
  let most = 0
  handler = (_req, res) => {
    open++
    most = Math.max(most, open)
    setTimeout(() => {
      open--
      res.end(BODY)
    }, 100)
  }
  try {
    const results = await Promise.all([cache.prefetch(URL_A, []), cache.prefetch(urlB, [])])
    assert.deepEqual(results.map((r) => r.kind), ['stored', 'stored'])
  } finally {
    handler = (_req, res) => res.end(BODY)
  }
  assert.equal(most, 1)
})

function seed(/** @type {string} */ dir, /** @type {Record<string, number>} */ mtimes) {
  mkdirSync(dir, { recursive: true })
  for (const [name, mtime] of Object.entries(mtimes)) {
    writeFileSync(join(dir, name), Buffer.alloc(600))
    utimesSync(join(dir, name), mtime, mtime)
  }
}

test('setCap evicts the oldest file and keeps the playing one', async () => {
  const { dir, cache } = make(10_000)
  seed(dir, { 'a-01-x.mp3': 10, 'b-01-y.mp3': 20, 'c-01-z.mp3': 30 })
  assert.deepEqual(await cache.setCap(1300, [join(dir, 'a-01-x.mp3')]), { kind: 'ok' })
  assert.deepEqual(readdirSync(dir).sort(), ['a-01-x.mp3', 'c-01-z.mp3'])
})

test('setCap 0 removes every audio and part file', async () => {
  const { dir, cache } = make(10_000)
  seed(dir, { 'a-01-x.mp3': 10, 'b-01-y.mp3.part': 20 })
  assert.deepEqual(await cache.setCap(0, []), { kind: 'ok' })
  assert.deepEqual(readdirSync(dir), [])
  assert.deepEqual(await cache.prefetch(URL_A, []), { kind: 'skipped', reason: 'off' })
})
