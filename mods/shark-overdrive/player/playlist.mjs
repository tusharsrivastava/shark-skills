// @ts-check
import path from 'node:path'

export const LIMITS = { bytes: 1_048_576, entries: 2000, fetchMs: 10_000, redirects: 5 }

const LOFIJAZZ_HOST = 'purrplecat-audio.pages.dev'
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,}$/
const SCHEME = /^([a-z][a-z0-9+.-]+):/i
const HTTP = /^https?:\/\//i

/** @typedef {{ url: string, title: string, artist: string | null, durationSec: number | null, isLive: boolean }} Entry */
/** @typedef {{ location: string, label: string | null, length: number | null }} Item */

export class PlaylistError extends Error {
  /** @param {'playlist-empty' | 'playlist-too-large'} code @param {string} detail */
  constructor(code, detail) {
    super(`${code}: ${detail}`)
    this.code = code
  }
}

/**
 * Tells whether a URL is on the lofijazz audio host.
 * @param {string} url - Any string.
 * @returns {boolean} True for an `http(s)` URL on `purrplecat-audio.pages.dev`.
 */
export function isLofijazzHost(url) {
  return parseUrl(url)?.hostname === LOFIJAZZ_HOST
}

/**
 * Splits a lofijazz track URL `/audio/<album>/<nn-slug>.mp3`.
 * @param {string} url - Any string.
 * @returns {{ album: string, slug: string } | null} Null when the URL has another host or shape.
 */
export function lofijazzTrack(url) {
  const parsed = parseUrl(url)
  if (parsed?.hostname !== LOFIJAZZ_HOST) return null
  const match = /^\/audio\/([^/]+)\/([^/]+)\.mp3$/.exec(parsed.pathname)
  if (!match || !SAFE_SEGMENT.test(match[1]) || !SAFE_SEGMENT.test(match[2])) return null
  return { album: match[1], slug: match[2] }
}

/**
 * Reads a `playlist` value into a source.
 * @param {string} value - `lofijazz:<name>`, an `http(s)` URL or an absolute path.
 * @param {string} lofijazzBase - The base URL of the lofijazz playlists, with a closing slash.
 * @returns {{ kind: 'lofijazz' | 'playlist', id: string, location: string } | null} Null for any other value.
 */
export function sourceOf(value, lofijazzBase) {
  const named = /^lofijazz:([A-Za-z0-9][A-Za-z0-9-]{0,})$/.exec(value)
  if (named) return { kind: 'lofijazz', id: value, location: `${lofijazzBase}${named[1]}.m3u8` }
  if (HTTP.test(value) || path.isAbsolute(value)) return { kind: 'playlist', id: value, location: value }
  return null
}

/** @param {string[]} lines @param {string} ext */
function isPlsText(lines, ext) {
  const extension = ext.replace(/^\./, '').toLowerCase()
  if (extension === 'pls') return true
  const isM3u = extension === 'm3u' || extension === 'm3u8'
  return !isM3u && /^\[playlist\]$/i.test(lines[0] ?? '')
}

/** @param {{ location: string }[]} items @param {string} base */
function resolveItems(items, base) {
  /** @type {Entry[]} */
  const entries = []
  let skipped = 0
  for (const item of items) {
    const url = resolveEntry(item.location, base)
    if (url === null) skipped++
    else entries.push(entryOf(url, item))
  }
  return { entries, skipped }
}

/**
 * Parses an `.m3u`, `.m3u8` or `.pls` text.
 * @param {string} text - The playlist text.
 * @param {{ base: string, ext: string }} where - `base` is the playlist URL or folder. `ext` is `m3u`, `m3u8` or `pls`, with or without a dot.
 * @returns {{ title: string | null, entries: Entry[], skipped: number, isHls: boolean }} `skipped` counts entries with another scheme.
 * @throws {PlaylistError} Code `playlist-too-large` or `playlist-empty`.
 */
export function parsePlaylist(text, { base, ext }) {
  const size = Buffer.byteLength(text)
  if (size > LIMITS.bytes) throw new PlaylistError('playlist-too-large', `${size} bytes`)
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const isPls = isPlsText(lines, ext)
  if (!isPls && lines.some((line) => line.startsWith('#EXT-X-'))) return hlsResult(lines, base)
  const parsed = isPls ? readPls(lines) : readM3u(lines)
  if (parsed.items.length > LIMITS.entries) throw new PlaylistError('playlist-too-large', `${parsed.items.length} entries`)
  const { entries, skipped } = resolveItems(parsed.items, base)
  if (entries.length === 0) throw new PlaylistError('playlist-empty', `${skipped} skipped`)
  return { title: parsed.title, entries, skipped, isHls: false }
}

/**
 * Gives the play order of a list.
 * @param {number} count - The number of entries.
 * @param {boolean} shuffle - True for a random order.
 * @param {() => number} [random] - A function that gives a number from 0 up to 1.
 * @returns {number[]} The indexes 0 to count - 1.
 */
export function order(count, shuffle, random = Math.random) {
  const indexes = Array.from({ length: count }, (_, i) => i)
  if (!shuffle) return indexes
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[indexes[i], indexes[j]] = [indexes[j], indexes[i]]
  }
  return indexes
}

/** @param {string} value */
function parseUrl(value) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null
  } catch {
    return null
  }
}

/** @param {string[]} lines @param {string} base */
function hlsResult(lines, base) {
  const named = lines.find((line) => line.startsWith('#PLAYLIST:'))
  const title = named ? named.slice('#PLAYLIST:'.length).trim() : null
  const entry = { url: base, title: title ?? lastSegment(base), artist: null, durationSec: null, isLive: true }
  return { title, entries: [entry], skipped: 0, isHls: true }
}

/** @param {string[]} lines @returns {{ title: string | null, items: Item[] }} */
function readM3u(lines) {
  /** @type {Item[]} */
  const items = []
  let title = null
  let pending = null
  for (const line of lines) {
    if (line.startsWith('#PLAYLIST:')) title = line.slice('#PLAYLIST:'.length).trim()
    else if (line.startsWith('#EXTINF:')) pending = extinf(line.slice('#EXTINF:'.length))
    else if (!line.startsWith('#')) {
      items.push({ location: line, label: pending?.label ?? null, length: pending?.length ?? null })
      pending = null
    }
  }
  return { title, items }
}

/** @param {string} body */
function extinf(body) {
  const comma = body.indexOf(',')
  const length = Number.parseInt(comma < 0 ? body : body.slice(0, comma), 10)
  const label = comma < 0 ? '' : body.slice(comma + 1).trim()
  return { length: Number.isNaN(length) ? null : length, label: label || null }
}

/** @param {string[]} lines @returns {{ title: string | null, items: Item[] }} */
function readPls(lines) {
  /** @type {Map<number, { file?: string, title?: string, length?: number }>} */
  const byNumber = new Map()
  for (const line of lines) {
    const match = /^(file|title|length)(\d+)\s{0,}=(.{0,})$/i.exec(line)
    if (!match) continue
    const n = Number(match[2])
    const slot = byNumber.get(n) ?? {}
    const key = match[1].toLowerCase()
    const value = match[3].trim()
    if (key === 'file') slot.file = value
    else if (key === 'title') slot.title = value
    else slot.length = Number.parseInt(value, 10)
    byNumber.set(n, slot)
  }
  const items = [...byNumber.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, slot]) => slot.file)
    .map(([, slot]) => ({ location: slot.file ?? '', label: slot.title || null, length: slot.length ?? null }))
  return { title: null, items }
}

/** @param {string} location @param {string} base @returns {string | null} */
function resolveEntry(location, base) {
  const scheme = SCHEME.exec(location)
  if (scheme) return /^https?$/i.test(scheme[1]) ? location : null
  if (HTTP.test(base)) return new URL(location, base).href
  return path.resolve(base, location)
}

/** @param {string} url @param {Item} item @returns {Entry} */
function entryOf(url, item) {
  const durationSec = item.length !== null && item.length > 0 ? item.length : null
  return { url, ...namesOf(url, item.label), durationSec, isLive: item.length === -1 }
}

/** @param {string} url @param {string | null} label @returns {{ title: string, artist: string | null }} */
function namesOf(url, label) {
  if (!label) return { title: lastSegment(url), artist: null }
  const split = label.indexOf(' - ')
  return split < 0 ? { title: label, artist: null } : { title: label.slice(split + 3), artist: label.slice(0, split) }
}

/**
 * Tells whether an entry has no known length and may be a live stream.
 * @param {Entry} entry - One playlist entry.
 * @returns {boolean} True for an `http(s)` entry that is not live and has no duration.
 */
export function needsProbe(entry) {
  return !entry.isLive && entry.durationSec === null && HTTP.test(entry.url)
}

/**
 * Marks an entry live. An entry without a name of its own takes the stream name.
 * @param {Entry} entry - One playlist entry.
 * @param {string | null} name - The `icy-name` of the stream, or null.
 * @returns {Entry} A copy of the entry with `isLive` true.
 */
export function liveEntry(entry, name) {
  const unnamed = entry.artist === null && entry.title === lastSegment(entry.url)
  return { ...entry, isLive: true, title: unnamed && name ? name : entry.title }
}

/**
 * Makes the one live entry of a bare stream URL.
 * @param {string} url - The final URL of the stream.
 * @param {string | null} name - The `icy-name` of the stream, or null.
 * @returns {Entry} An entry titled with the name, or with the last path segment.
 */
export function streamEntry(url, name) {
  return liveEntry({ url, title: lastSegment(url), artist: null, durationSec: null, isLive: true }, name)
}

/** @param {string} location */
function lastSegment(location) {
  const withoutQuery = location.split(/[?#]/)[0]
  return withoutQuery.split(/[\\/]/).filter(Boolean).pop() ?? location
}
