// @ts-check
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { albumOf, coverUrl } from './art-grid.mjs'

/** @typedef {import('./backend.mjs').Bins} Bins */

const RUN_LIMIT_MS = 10_000
const FETCH_LIMIT_MS = 10_000
const RGBA_BYTES = 16 * 8 * 4

const pngArgs = (/** @type {string} */ input, /** @type {string} */ out) =>
  ['-v', 'error', '-y', '-i', input, '-an', '-frames:v', '1', '-vf', 'scale=64:64', out]
const rgbaArgs = (/** @type {string} */ input, /** @type {string} */ out) =>
  ['-v', 'error', '-y', '-i', input, '-an', '-frames:v', '1', '-vf', 'scale=16:8:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgba', out]

/** Runs one ffmpeg program with a time limit. Resolves true at exit code 0, else false. */
function runFfmpeg(/** @type {string} */ ffmpeg, /** @type {string[]} */ args) {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, args, { stdio: 'ignore' })
    const limit = setTimeout(() => child.kill('SIGKILL'), RUN_LIMIT_MS)
    child.once('error', () => {
      clearTimeout(limit)
      resolve(false)
    })
    child.once('exit', (code) => {
      clearTimeout(limit)
      resolve(code === 0)
    })
  })
}

/**
 * Makes the 64 x 64 PNG and the 16 x 8 RGBA of one input. Removes both files when a run fails.
 * @returns {Promise<boolean>}
 */
async function convert(/** @type {string} */ ffmpeg, /** @type {string} */ input, /** @type {string} */ png, /** @type {string} */ rgba) {
  const made =
    (await runFfmpeg(ffmpeg, pngArgs(input, png))) &&
    (await runFfmpeg(ffmpeg, rgbaArgs(input, rgba))) &&
    existsSync(png) &&
    existsSync(rgba) &&
    statSync(rgba).size === RGBA_BYTES
  if (!made) {
    rmSync(png, { force: true })
    rmSync(rgba, { force: true })
  }
  return made
}

/** Downloads the site cover to `target`. Resolves true when the file is in place. */
async function fetchCover(/** @type {typeof fetch} */ fetchImpl, /** @type {string} */ url, /** @type {string} */ userAgent, /** @type {string} */ target) {
  const response = await fetchImpl(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(FETCH_LIMIT_MS) })
  if (response.status !== 200) return false
  const part = `${target}.part`
  await writeFile(part, Buffer.from(await response.arrayBuffer()))
  await rename(part, target)
  return true
}

/**
 * Makes the cover art of one entry: its embedded cover first, then the site cover of its album.
 * @param {{ bins: Bins, artDir: string, url: string, input: string, coverBase: string, userAgent: string, fetchImpl?: typeof fetch }} opts
 *   artDir: <data>/music/art; input: the cache path or the url
 * @returns {Promise<{ png: string, rgba: string, album: string } | null>}  album: the album, or the key for another host; never rejects
 */
export async function artFor({ bins, artDir, url, input, coverBase, userAgent, fetchImpl = fetch }) {
  try {
    const album = albumOf(url)
    const key = album ?? createHash('sha256').update(url).digest('hex').slice(0, 12)
    const png = join(artDir, `${key}.png`)
    const rgba = join(artDir, `${key}.rgba`)
    mkdirSync(artDir, { recursive: true })
    const have = () => existsSync(png) && existsSync(rgba) && statSync(rgba).size === RGBA_BYTES
    if (!have() && !(await convert(bins.ffmpeg, input, png, rgba)) && album) {
      const cover = join(artDir, `${album}-96.webp`)
      if ((existsSync(cover) || (await fetchCover(fetchImpl, coverUrl(album, coverBase), userAgent, cover)))) {
        await convert(bins.ffmpeg, cover, png, rgba)
      }
    }
    if (!have()) return null
    return { png, rgba, album: key }
  } catch {
    return null
  }
}
