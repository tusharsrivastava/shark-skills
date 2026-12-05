// @ts-check
import { createHash } from 'node:crypto'
import path from 'node:path'

const MAX_SOCKET_BYTES = 100

/**
 * Gives the folder of the player data under the plugin data folder.
 * @param {string} dataDir - The `CLAUDE_PLUGIN_DATA` path.
 * @returns {string} The absolute path of `<dataDir>/music`.
 */
export function musicDir(dataDir) {
  return path.join(dataDir, 'music')
}

/**
 * Gives the socket path (a named pipe on win32) of the daemon for one data folder and one user.
 * @param {{ dataDir: string, uid: number | string, tmpdir: string, platform: string }} where - `uid` is the user name on win32.
 * @returns {string} A path of at most 100 bytes on POSIX.
 * @example
 * socketPath({ dataDir: '/d', uid: 501, tmpdir: '/tmp', platform: 'linux' }) // '/tmp/sm-<12 hex>.sock'
 */
export function socketPath({ dataDir, uid, tmpdir, platform }) {
  const hash = createHash('sha256').update(`${dataDir}\0${uid}`).digest('hex').slice(0, 12)
  if (platform === 'win32') return `\\\\.\\pipe\\sm-${hash}`
  const preferred = path.join(tmpdir, `sm-${hash}.sock`)
  return Buffer.byteLength(preferred) > MAX_SOCKET_BYTES ? `/tmp/sm-${hash}.sock` : preferred
}
