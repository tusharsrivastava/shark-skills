// @ts-check
import { lofijazzTrack } from './playlist.mjs'

const SIDE = 16
const CELLS = SIDE / 2
const BLOCK = [[0, 0], [0, 1], [1, 0], [1, 1]]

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

/**
 * Averages a 16 x 16 RGBA picture into 8 x 8 colours.
 * @param {Uint8Array} rgba16 - 1024 bytes, row by row.
 * @returns {string[][]} 8 rows of 8 `#rrggbb` strings. Alpha is ignored.
 * @throws {RangeError} The input is not 1024 bytes.
 */
export function gridOf(rgba16) {
  const expected = SIDE * SIDE * 4
  if (rgba16.length !== expected) throw new RangeError(`gridOf needs ${expected} bytes, got ${rgba16.length}`)
  return Array.from({ length: CELLS }, (_, row) => Array.from({ length: CELLS }, (_, col) => cellColour(rgba16, row, col)))
}

/** @param {Uint8Array} rgba @param {number} row @param {number} col */
function cellColour(rgba, row, col) {
  const hex = [0, 1, 2].map((channel) => {
    const sum = BLOCK.reduce((total, [dy, dx]) => total + rgba[((row * 2 + dy) * SIDE + col * 2 + dx) * 4 + channel], 0)
    return Math.round(sum / 4).toString(16).padStart(2, '0')
  })
  return `#${hex.join('')}`
}
