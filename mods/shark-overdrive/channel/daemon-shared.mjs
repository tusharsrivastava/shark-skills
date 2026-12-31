// @ts-check
/** The values that the daemon and its parts share. */

export const TEXT_MAX = 3500

/**
 * @typedef {{ channels: Record<string, string>, owner: string, allow: string[], approvers: string[], parallel?: number }} Routing
 * @typedef {'standby' | 'client'} Role
 * @typedef {{ repo: string, pid: number, lastSeen: number, role: Role, conn: import('node:net').Socket }} Session
 */

/** An error that a socket op answers with its `code`. */
export class OpError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * Compares two Slack timestamps.
 *
 * @param {string} a @param {string} b
 * @returns True when `a` is later than `b`.
 * @example tsAfter('2.000100', '2.000099') // true
 */
export const tsAfter = (a, b) => BigInt(a.replace('.', '')) > BigInt(b.replace('.', ''))
