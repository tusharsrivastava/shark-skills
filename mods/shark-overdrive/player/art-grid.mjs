// @ts-check
import { lofijazzTrack } from './playlist.mjs'

/**
 * Gives the album of a lofijazz track URL.
 * @param {string} url - The track URL.
 * @returns {string | null} The album, or null for any other URL.
 */
export function albumOf(url) {
  return lofijazzTrack(url)?.album ?? null
}

/**
 * Gives the URL of the site cover of an album.
 * @param {string} album - The album.
 * @param {string} base - The cover base URL, with a closing slash.
 * @returns {string} `<base><album>-96.webp`.
 */
export function coverUrl(album, base) {
  return `${base}${album}-96.webp`
}
