// @ts-check
/** Tells a long-lived channel process when its code is old. */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildId } from '../player/build.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/**
 * Gives the version of the plugin that holds this file.
 *
 * @returns The version of `plugin.json`, or `unknown` when it cannot be read.
 */
export function pluginVersion() {
  try {
    return String(JSON.parse(readFileSync(join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version)
  } catch {
    return 'unknown'
  }
}

/** @param {string} version */
const partsOf = (version) => /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number) ?? null

/**
 * Compares two plugin versions by their three numbers.
 *
 * @param {string} version @param {string} than
 * @returns True when `version` is higher; false when one of them is not a version.
 * @example isNewer('0.10.0', '0.9.9') // true
 */
export function isNewer(version, than) {
  const [a, b] = [partsOf(version), partsOf(than)]
  if (!a || !b) return false
  const at = a.findIndex((n, i) => n !== b[i])
  return at >= 0 && a[at] > b[at]
}

/**
 * Watches the code of a running daemon: its files on disk, and the plugin version of each client.
 *
 * @param {() => string} [read] - Gives the build of the files on disk. Default: the build of this folder.
 * @param {string} [version] - The plugin version of the daemon. Default: the version of `plugin.json`.
 * @returns The watch: `version`, `greet`, `track` and `due`.
 * @example
 * const code = codeWatch(() => build, '0.7.0')
 * code.greet('0.8.0') // '0.7.0'
 * code.due() // 'client'
 */
export function codeWatch(read = () => buildId(HERE), version = pluginVersion()) {
  const started = read()
  let last = started
  let hasNewerClient = false
  /** @type {Set<Promise<unknown>>} */
  const running = new Set()

  const readOrLast = () => {
    try {
      return read()
    } catch {
      return started
    }
  }

  return {
    version,

    /** Notes the plugin version of a client. @param {string | undefined} client @returns The version of the daemon. */
    greet(client) {
      hasNewerClient ||= isNewer(client ?? '', version)
      return version
    },

    /** Holds `due` at null until the work settles. @template T @param {Promise<T>} work @returns {Promise<T>} The same work. */
    track(work) {
      const entry = work.then(
        () => running.delete(entry),
        () => running.delete(entry),
      )
      running.add(entry)
      return work
    },

    /** @returns {'client' | 'files' | null} Why the daemon must be replaced; null while work runs, or before two calls in a row read the same new build. */
    due() {
      const build = readOrLast()
      const isSettled = build === last
      last = build
      if (running.size > 0) return null
      if (hasNewerClient) return 'client'
      return isSettled && build !== started ? 'files' : null
    },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'build') process.stdout.write(`${buildId(HERE)}\n`)
