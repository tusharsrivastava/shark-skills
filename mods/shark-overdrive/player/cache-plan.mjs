// @ts-check
import { lofijazzTrack } from './playlist.mjs'

const MB = 1_000_000
const CAPS = new Map([
  ['50', 50 * MB],
  ['100', 100 * MB],
  ['200', 200 * MB],
])

/**
 * Turns a `musicCache` setting into a size.
 * @param {string} setting - `off`, `50`, `100` or `200` (MB).
 * @returns {number} The cap in bytes. `off` and an unknown value give 0.
 */
export function capBytes(setting) {
  return CAPS.get(String(setting)) ?? 0
}

/**
 * Gives the cache file name of a lofijazz track URL.
 * @param {string} url - The track URL.
 * @returns {string | null} `<album>-<nn-slug>.mp3`, or null for any other URL.
 * @example
 * cacheName('https://purrplecat-audio.pages.dev/audio/moon/03-night.mp3') // 'moon-03-night.mp3'
 */
export function cacheName(url) {
  const track = lofijazzTrack(url)
  return track === null ? null : `${track.album}-${track.slug}.mp3`
}

/**
 * Chooses the cache files to remove so that the cache and an incoming file fit in the cap.
 * @param {Array<{ name: string, size: number, mtimeMs: number }>} files - The cache files, with size in bytes.
 * @param {number} cap - The cap in bytes. 0 removes every file that is not kept.
 * @param {number} incomingBytes - The size of the file to store next.
 * @param {string[]} keep - File names or paths that stay. A path matches by its last segment.
 * @returns {string[]} The names to remove, oldest `mtimeMs` first.
 */
export function evictionPlan(files, cap, incomingBytes, keep) {
  const kept = new Set(keep.map((entry) => entry.split(/[\\/]/).pop()))
  const oldestFirst = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
  let total = files.reduce((sum, file) => sum + file.size, 0)
  /** @type {string[]} */
  const remove = []
  for (const file of oldestFirst) {
    if (total + incomingBytes <= cap) break
    if (kept.has(file.name)) continue
    remove.push(file.name)
    total -= file.size
  }
  return remove
}
