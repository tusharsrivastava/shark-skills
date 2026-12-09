// @ts-check
import { isLofijazzHost } from './playlist.mjs'

const CREDIT = Object.freeze({
  text: 'Music by Purrple Cat',
  url: 'https://purrplecat.com',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
})

const INSTALL_HINTS = /** @type {Record<string, string>} */ ({
  darwin: 'brew install ffmpeg',
  linux: 'sudo apt install ffmpeg',
  win32: 'winget install ffmpeg',
})

const TEXTS = /** @type {Record<string, string>} */ ({
  'playlist-unreadable': 'The playlist did not load. The old list plays.',
  'playlist-empty': 'The playlist has no tracks.',
  'playlist-too-large': 'The playlist is too large.',
  network: 'The network failed. The cache plays (when the cache stays).',
  'track-failed': 'Playback failed. Press m to try again.',
  'cache-failed': 'The cache is not writable. Streaming only.',
})

/**
 * Gives the credit of the track that plays from a URL.
 * @param {string} url - The track URL.
 * @returns {{ text: string, url: string, licenceUrl: string } | null} The Purrple Cat credit, or null for any other host.
 */
export function creditFor(url) {
  return isLofijazzHost(url) ? { ...CREDIT } : null
}

/**
 * Gives the pane text of a player error code.
 * @param {string} code - A `MusicErrorCode`.
 * @param {string} platform - `process.platform`. It picks the install hint of `no-backend`.
 * @returns {{ code: string, text: string }} The code and its text.
 * @example
 * errorOf('no-backend', 'darwin').text // 'Music needs ffplay and ffmpeg. Install: brew install ffmpeg'
 */
export function errorOf(code, platform) {
  if (code === 'no-backend') {
    const hint = INSTALL_HINTS[platform]
    const base = 'Music needs ffplay and ffmpeg.'
    return { code, text: hint ? `${base} Install: ${hint}` : base }
  }
  return { code, text: TEXTS[code] ?? 'Music failed.' }
}
