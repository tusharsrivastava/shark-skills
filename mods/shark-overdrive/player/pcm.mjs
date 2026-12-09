// @ts-check

export const BYTE_RATE = 176_400
export const LEAD_SEC = 0.4
export const SILENCE_LEAD_SEC = 0.1

const FRAME_BYTES = 4
const EPSILON = 1e-6

/**
 * Gives how many PCM bytes the daemon may have written for an audio clock value.
 * @param {number} clockSec - The audio clock in seconds.
 * @returns {number} A whole number of s16le stereo frames, in bytes.
 * @example
 * allowedBytes(0) // 70560
 */
export function allowedBytes(clockSec) {
  const sec = Math.max(0, clockSec) + LEAD_SEC
  const bytes = Math.floor(sec * BYTE_RATE + EPSILON)
  return bytes - (bytes % FRAME_BYTES)
}

/**
 * Clamps a volume to an integer from 0 to 100.
 * @param {number} n - The wanted volume. `NaN` gives 0.
 * @returns {number} The volume, rounded.
 */
export function clampVolume(n) {
  if (Number.isNaN(n)) return 0
  return Math.min(100, Math.max(0, Math.round(n)))
}

/**
 * Scales s16le samples by a volume.
 * @param {Buffer} pcm - Little-endian 16-bit samples.
 * @param {number} volume - An integer from 0 to 100.
 * @returns {Buffer} A new buffer. Each sample is `Math.round(sample * volume / 100)`.
 * @example
 * scaleSamples(pcm, 50) // 12000 gives 6000
 */
export function scaleSamples(pcm, volume) {
  const out = Buffer.from(pcm)
  const whole = out.length - (out.length % 2)
  for (let at = 0; at < whole; at += 2) {
    out.writeInt16LE(Math.round((pcm.readInt16LE(at) * volume) / 100), at)
  }
  return out
}
