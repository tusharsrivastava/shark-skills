// @ts-check
import { mkdirSync, readdirSync, statSync, utimesSync } from 'node:fs'
import { open, rename, rm, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { cacheName, evictionPlan } from './cache-plan.mjs'

/**
 * @typedef {{ kind: 'stored', path: string }
 *   | { kind: 'skipped', reason: 'off' | 'not-cacheable' | 'present' | 'too-large' }
 *   | { kind: 'failed', code: 'network' | 'cache-failed' }} PrefetchResult
 */
/** @typedef {{ kind: 'ok' } | { kind: 'failed', code: 'cache-failed' }} SetCapResult */
/**
 * @typedef {object} Cache
 * @property {(url: string) => string} sourceFor  the path of the complete cache file, else the url; a hit sets its mtime to now
 * @property {(url: string, keep: string[]) => Promise<PrefetchResult>} prefetch  one download at a time
 * @property {(capBytes: number, keep: string[]) => Promise<SetCapResult>} setCap  evicts at once; 0 removes every .mp3 and .part file
 */

/** A failure with a result code. */
class CacheError extends Error {
  /** @param {'network' | 'cache-failed'} code @param {unknown} cause */
  constructor(code, cause) {
    super(`${code}: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.code = code
  }
}

/** @param {'network' | 'cache-failed'} code */
const rethrowAs = (code) => (/** @type {unknown} */ cause) => {
  throw new CacheError(code, cause)
}

/**
 * Copies a response body to a file. Returns false when the body is larger than the cap.
 * @param {ReadableStream<Uint8Array>} body @param {import('node:fs/promises').FileHandle} file
 * @param {number} cap @param {() => void} touch
 */
async function copyBody(body, file, cap, touch) {
  const reader = body.getReader()
  let received = 0
  for (;;) {
    const { done, value } = await reader.read().catch(rethrowAs('network'))
    if (done) return true
    touch()
    received += value.length
    if (received > cap) return false
    await file.write(value).catch(rethrowAs('cache-failed'))
  }
}

/**
 * Makes the audio cache of the daemon: a folder of complete .mp3 files in least-recently-played order.
 * @param {{ dir: string, capBytes: number, userAgent: string, idleMs?: number, fetchImpl?: typeof fetch, log: (line: string) => void }} opts
 *   dir: <data>/music/cache; capBytes: 0 means off; idleMs: the longest wait for a byte, default 10_000
 * @returns {Cache}
 */
export function createCache({ dir, capBytes, userAgent, idleMs = 10_000, fetchImpl = fetch, log }) {
  let cap = capBytes
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    log(`cache.mkdir_failed cache-failed ${error instanceof Error ? error.message : String(error)}`)
  }
  /** @type {{ controller: AbortController, capChanged: boolean } | null} */
  let active = null
  let tail = Promise.resolve()

  const keepNames = (/** @type {string[]} */ keep) => new Set([...keep, ...keep.map((k) => basename(k))])

  async function listFiles() {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.mp3'))
    return Promise.all(names.map(async (name) => ({ name, ...pick(await stat(join(dir, name))) })))
  }

  async function evict(/** @type {number} */ incoming, /** @type {string[]} */ keep) {
    const protectedNames = keepNames(keep)
    const plan = evictionPlan(await listFiles(), cap, incoming, [...protectedNames])
    for (const name of plan.filter((n) => !protectedNames.has(n))) await rm(join(dir, name), { force: true })
  }

  async function download(/** @type {string} */ url, /** @type {string[]} */ keep) {
    const name = /** @type {string} */ (cacheName(url))
    const target = join(dir, name)
    const part = `${target}.part`
    const run = { controller: new AbortController(), capChanged: false }
    active = run
    let idle = setTimeout(() => run.controller.abort(), idleMs)
    const touch = () => {
      clearTimeout(idle)
      idle = setTimeout(() => run.controller.abort(), idleMs)
    }
    /** @type {import('node:fs/promises').FileHandle | null} */
    let file = null
    try {
      const response = await Promise.resolve()
        .then(() => fetchImpl(url, { headers: { 'User-Agent': userAgent }, signal: run.controller.signal }))
        .catch(rethrowAs('network'))
      if (response.status !== 200 || !response.body) throw new CacheError('network', `status ${response.status}`)
      const length = Number(response.headers.get('content-length') ?? 0)
      if (length > cap) {
        await response.body.cancel()
        return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'too-large' })
      }
      await evict(length, keep).catch(rethrowAs('cache-failed'))
      file = await open(part, 'w').catch(rethrowAs('cache-failed'))
      if (!(await copyBody(response.body, file, cap, touch))) {
        return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'too-large' })
      }
      await file.close()
      file = null
      await rename(part, target).catch(rethrowAs('cache-failed'))
      return /** @type {PrefetchResult} */ ({ kind: 'stored', path: target })
    } catch (error) {
      if (run.capChanged) return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'off' })
      const code = error instanceof CacheError ? error.code : 'cache-failed'
      log(`cache.prefetch_failed ${code} ${url} ${error instanceof Error ? error.message : String(error)}`)
      return /** @type {PrefetchResult} */ ({ kind: 'failed', code })
    } finally {
      clearTimeout(idle)
      run.controller.abort()
      active = null
      await file?.close().catch(() => {})
      await rm(part, { force: true }).catch(() => {})
    }
  }

  async function prefetchOne(/** @type {string} */ url, /** @type {string[]} */ keep) {
    if (cap <= 0) return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'off' })
    const name = cacheName(url)
    if (!name) return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'not-cacheable' })
    mkdirSync(dir, { recursive: true })
    const present = await stat(join(dir, name)).then(() => true, () => false)
    if (present) return /** @type {PrefetchResult} */ ({ kind: 'skipped', reason: 'present' })
    return download(url, keep)
  }

  return {
    sourceFor(url) {
      const name = cacheName(url)
      if (!name) return url
      const path = join(dir, name)
      try {
        if (!statSync(path).isFile()) return url
        const now = new Date()
        utimesSync(path, now, now)
        return path
      } catch {
        return url
      }
    },
    prefetch(url, keep) {
      const run = tail.then(() => prefetchOne(url, keep).catch((e) => {
        log(`cache.prefetch_failed cache-failed ${url} ${e instanceof Error ? e.message : String(e)}`)
        return /** @type {PrefetchResult} */ ({ kind: 'failed', code: 'cache-failed' })
      }))
      tail = run.then(() => {})
      return run
    },
    async setCap(next, keep) {
      cap = next
      try {
        mkdirSync(dir, { recursive: true })
        if (next === 0) {
          if (active) {
            active.capChanged = true
            active.controller.abort()
          }
          for (const name of readdirSync(dir).filter((n) => n.endsWith('.mp3') || n.endsWith('.part'))) await rm(join(dir, name), { force: true })
        } else {
          await evict(0, keep)
        }
        return { kind: 'ok' }
      } catch (error) {
        log(`cache.set_cap_failed cache-failed ${error instanceof Error ? error.message : String(error)}`)
        return { kind: 'failed', code: 'cache-failed' }
      }
    },
  }
}

function pick(/** @type {import('node:fs').Stats} */ s) {
  return { size: s.size, mtimeMs: s.mtimeMs }
}
