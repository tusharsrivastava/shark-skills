// @ts-check
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * Gives the build id of the player code in one folder.
 *
 * @param {string} dir - The player folder. Only its `*.mjs` files count, without `*.test.mjs`.
 * @returns {string} The first 12 hex characters of a SHA-256 over the file names and contents, sorted by name.
 */
export function buildId(dir) {
  const hash = createHash('sha256')
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs')).sort()
  for (const name of names) hash.update(`${name}\0`).update(fs.readFileSync(path.join(dir, name))).update('\0')
  return hash.digest('hex').slice(0, 12)
}

/**
 * Gives the build id of this player, or the test value of `SHARK_MUSIC_BUILD`.
 *
 * @param {NodeJS.ProcessEnv} env - The environment of the process.
 * @returns {string} The build id.
 */
export function currentBuild(env) {
  return env.SHARK_MUSIC_BUILD || buildId(HERE)
}
