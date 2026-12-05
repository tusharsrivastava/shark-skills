// @ts-check
// Test doubles of the P2b modules, built to the signatures of contract section 3.10.

/**
 * Builds the four doubles and the record of what the daemon called.
 *
 * @param {object} [opts] - The behaviour of the doubles.
 * @param {{ bins: any } | { missing: string[] }} [opts.detectResult] - What `detect` gives; the test can change `doubles.detectResult`.
 * @param {(call: any) => any} [opts.autoEnd] - Gives a TrackEnd to fire at once for a `startTrack` call, or null.
 * @param {string[]} [opts.cachedUrls] - The URLs for which `sourceFor` gives a cache path.
 * @returns {any} `{ deps, calls, events, handles, detectResult, prefetchResult, setCapResult, artResults, fireEnd }`.
 */
export function makeDoubles(opts = {}) {
  const bins = { ffmpeg: '/fake/ffmpeg', ffplay: '/fake/ffplay' }
  /** @type {any} */
  const doubles = {
    detectResult: opts.detectResult ?? { bins },
    prefetchResult: { kind: 'stored', path: '/fake/cache/x.mp3' },
    setCapResult: { kind: 'ok' },
    artResults: /** @type {any[]} */ ([]),
    stopDelayMs: 0,
    calls: { detect: /** @type {any[]} */ ([]), startTrack: /** @type {any[]} */ ([]), sourceFor: /** @type {string[]} */ ([]), prefetch: /** @type {any[]} */ ([]), setCap: /** @type {any[]} */ ([]), artFor: /** @type {any[]} */ ([]) },
    events: /** @type {string[]} */ ([]),
    handles: /** @type {any[]} */ ([]),
  }
  const cached = new Set(opts.cachedUrls ?? [])

  doubles.deps = {
    fetchImpl: globalThis.fetch,
    detect(/** @type {string} */ pathValue, /** @type {string} */ platform) {
      doubles.calls.detect.push({ pathValue, platform })
      return doubles.detectResult
    },
    startTrack(/** @type {any} */ startOpts) {
      const handle = {
        opts: startOpts,
        paused: false,
        stopped: false,
        volume: startOpts.volume,
        position: 0,
        pause() { handle.paused = true },
        resume() { handle.paused = false },
        setVolume(/** @type {number} */ v) { handle.volume = v },
        positionSec: () => handle.position,
        async stop() {
          handle.stopped = true
          await new Promise((resolve) => setTimeout(resolve, doubles.stopDelayMs))
          doubles.events.push(`stop-resolved:${doubles.handles.indexOf(handle)}`)
        },
      }
      doubles.calls.startTrack.push(startOpts)
      doubles.handles.push(handle)
      doubles.events.push(`startTrack:${startOpts.source}`)
      const end = opts.autoEnd?.(startOpts)
      if (end) startOpts.onEnd(end)
      return handle
    },
    createCache(/** @type {any} */ cacheOpts) {
      doubles.calls.createCache = cacheOpts
      return {
        sourceFor(/** @type {string} */ url) {
          doubles.calls.sourceFor.push(url)
          return cached.has(url) ? `/fake/cache/${url.split('/').pop()}` : url
        },
        async prefetch(/** @type {string} */ url, /** @type {string[]} */ keep) {
          doubles.calls.prefetch.push({ url, keep })
          return doubles.prefetchResult
        },
        async setCap(/** @type {number} */ capBytes, /** @type {string[]} */ keep) {
          doubles.calls.setCap.push({ capBytes, keep })
          return doubles.setCapResult
        },
      }
    },
    async artFor(/** @type {any} */ artOpts) {
      doubles.calls.artFor.push(artOpts)
      return doubles.artResults.length ? doubles.artResults.shift() : null
    },
  }

  /** @param {number} index @param {any} end */
  doubles.fireEnd = (index, end) => doubles.handles[index].opts.onEnd(end)
  return doubles
}
