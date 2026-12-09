// @ts-check
import { LIMITS } from './playlist.mjs'

export const PROBE_MS = 5000

const PLAYLIST_TYPES = new Set(['audio/x-mpegurl', 'audio/mpegurl', 'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/x-scpls'])

export class LoadError extends Error {
  /** @param {string} code @param {string} detail */
  constructor(code, detail) {
    super(detail)
    this.code = code
  }
}

/**
 * Reads what the response headers say about a stream.
 *
 * @param {Headers} headers - The headers of one response.
 * @returns {{ isAudio: boolean, hasIcy: boolean, hasLength: boolean, name: string | null }} `isAudio` is true for an audio type that is not a playlist type. `name` is the `icy-name` header.
 */
export function readStreamHeaders(headers) {
  const type = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  return {
    isAudio: type.startsWith('audio/') && !PLAYLIST_TYPES.has(type),
    hasIcy: [...headers.keys()].some((key) => key.toLowerCase().startsWith('icy-')),
    hasLength: headers.has('content-length'),
    name: headers.get('icy-name')?.trim() || null,
  }
}

/**
 * Sends one GET and follows the redirects by hand, as far as the redirect limit allows.
 *
 * @param {string} location - The `http(s)` URL to fetch.
 * @param {{ fetchImpl: typeof fetch, userAgent: string }} env - The fetch function and the `User-Agent` to send.
 * @param {number} timeoutMs - The time limit for the headers and the body, in ms.
 * @returns {Promise<{ res: Response, url: string }>} The response with status 200, and its final URL.
 * @throws {LoadError} Code `playlist-unreadable` for a status other than 200, a bad redirect or too many redirects.
 */
export async function getFollowing(location, { fetchImpl, userAgent }, timeoutMs) {
  let url = location
  for (let hop = 0; hop <= LIMITS.redirects; hop++) {
    const res = await fetchImpl(url, { redirect: 'manual', headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) })
    if (res.status >= 300 && res.status < 400) {
      const next = new URL(res.headers.get('location') ?? '', url)
      if (!/^https?:$/.test(next.protocol)) throw new LoadError('playlist-unreadable', `redirect to ${next.protocol}`)
      url = next.href
      continue
    }
    if (res.status !== 200) throw new LoadError('playlist-unreadable', `http ${res.status} for ${url}`)
    return { res, url }
  }
  throw new LoadError('playlist-unreadable', `more than ${LIMITS.redirects} redirects for ${location}`)
}

/**
 * Asks a stream URL whether it is live. The body is not read.
 *
 * @param {string} url - The `http(s)` URL of one entry.
 * @param {{ fetchImpl: typeof fetch, userAgent: string }} env - The fetch function and the `User-Agent` to send.
 * @returns {Promise<{ live: boolean, name: string | null }>} Live for an `icy-*` header, or for audio with no length. Never rejects: a failure gives `live: false`.
 */
export async function probeLive(url, env) {
  try {
    const { res } = await getFollowing(url, env, PROBE_MS)
    const info = readStreamHeaders(res.headers)
    void res.body?.cancel().catch(() => {})
    return { live: info.hasIcy || (info.isAudio && !info.hasLength), name: info.name }
  } catch {
    return { live: false, name: null }
  }
}
