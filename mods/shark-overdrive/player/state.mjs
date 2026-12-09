// @ts-check
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_VOLUME = 70
export const LOG_KEEP_BYTES = 256 * 1024

/** @typedef {{ pid: number, session: string }} PidRow */
/** @typedef {{ v: 1, volume: number, pids: PidRow[] }} PersistedState */

/**
 * Reads the state file of the daemon. A missing or damaged file gives the defaults.
 *
 * @param {string} musicDir - The data folder of the player, `<CLAUDE_PLUGIN_DATA>/music`.
 * @returns {PersistedState} The saved volume (integer 0..100) and the saved pid table.
 */
export function loadState(musicDir) {
  const fallback = { v: /** @type {const} */ (1), volume: DEFAULT_VOLUME, pids: [] }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(musicDir, 'state.json'), 'utf8'))
    const volume = Number.isInteger(raw.volume) && raw.volume >= 0 && raw.volume <= 100 ? raw.volume : DEFAULT_VOLUME
    const rows = Array.isArray(raw.pids) ? raw.pids : []
    const pids = rows.filter((/** @type {any} */ r) => Number.isInteger(r?.pid) && r.pid > 0 && typeof r.session === 'string')
    return { v: 1, volume, pids: pids.map((/** @type {PidRow} */ r) => ({ pid: r.pid, session: r.session })) }
  } catch {
    return fallback
  }
}

/**
 * Writes the state file with write-temp-then-rename.
 *
 * @param {string} musicDir - The data folder of the player.
 * @param {PersistedState} state - The state to keep.
 * @throws {Error} The folder is not writable.
 */
export function saveState(musicDir, state) {
  fs.mkdirSync(musicDir, { recursive: true })
  const target = path.join(musicDir, 'state.json')
  const temp = `${target}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(state))
  fs.renameSync(temp, target)
}

/**
 * Cuts daemon.log to its last 256 KB and returns a function that appends one line.
 *
 * @param {string} musicDir - The data folder of the player.
 * @returns {(code: string, detail: string) => void} Appends `<ISO time> <code> <detail>`; never throws.
 */
export function openLog(musicDir) {
  const file = path.join(musicDir, 'daemon.log')
  try {
    fs.mkdirSync(musicDir, { recursive: true })
    const size = fs.statSync(file).size
    if (size > LOG_KEEP_BYTES) {
      const keep = fs.readFileSync(file).subarray(size - LOG_KEEP_BYTES)
      fs.writeFileSync(file, keep)
    }
  } catch {}
  return (code, detail) => {
    const line = `${new Date().toISOString()} ${code} ${String(detail).replace(/\s+/g, ' ')}\n`
    try {
      fs.appendFileSync(file, line)
    } catch {}
  }
}

/**
 * Names the file at a path by its device and inode.
 *
 * @param {string} file - The path to look at.
 * @returns {string | null} `<dev>:<ino>`, or null when nothing is at the path.
 */
export function fileIdentity(file) {
  try {
    const { dev, ino } = fs.statSync(file, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return null
  }
}

/**
 * Removes the lock file only when it holds the given pid.
 *
 * @param {string} lock - The path of `daemon.lock`.
 * @param {number} pid - The pid that must be in the lock.
 * @returns {boolean} true when the lock was removed.
 */
export function removeLockOf(lock, pid) {
  try {
    if (Number.parseInt(fs.readFileSync(lock, 'utf8'), 10) !== pid) return false
    fs.rmSync(lock, { force: true })
    return true
  } catch {
    return false
  }
}
