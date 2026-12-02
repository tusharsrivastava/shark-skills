import type { Activity } from '../types'
import { ACCENT, BASELINE, DEEP } from '../src/ui/palette'

// Sonar: tool calls per 10-second bucket, drawn as a one-row braille chart
// (a Raster in the terminal) or as block characters elsewhere. Pure functions.

export const BUCKET_MS = 10_000
export const KEEP_BUCKETS = 360 // one hour

export const bucketOf = (ms: number) => Math.floor(ms / BUCKET_MS)

/** A colour between two hex colours: t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number) {
  const ch = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  const one = (at: number) => Math.round(ch(a, at) + (ch(b, at) - ch(a, at)) * t).toString(16).padStart(2, '0')
  return `#${one(1)}${one(3)}${one(5)}`
}

// The last `count` buckets, oldest first.
export const samplesOf = (activity: Activity, count: number) => {
  const now = bucketOf(Date.now())
  return Array.from({ length: count }, (_, i) => activity[String(now - count + 1 + i)] ?? 0)
}

// Braille: two samples per cell (left and right dot column), 0-4 dots from the bottom.
const LEFT_DOTS = [0x40, 0x04, 0x02, 0x01]
const RIGHT_DOTS = [0x80, 0x20, 0x10, 0x08]
export const brailleCell = (a: number, b: number) =>
  0x2800 + LEFT_DOTS.slice(0, a).reduce((m, d) => m | d, 0) + RIGHT_DOTS.slice(0, b).reduce((m, d) => m | d, 0)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
// Standard padded base64; written here, so the chart needs no runtime extra.
export const base64 = (bytes: Uint8Array) => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!
    out += b === undefined ? '=' : B64[(n >> 6) & 63]!
    out += c === undefined ? '=' : B64[n & 63]!
  }
  return out
}

const TERMINAL_BG = 0x01000000
const SPARK = ' ▁▂▃▄▅▆▇█'

// RasterProps.cells for one row: little-endian u32 [codePoint, fg, bg] per cell,
// coloured from deep teal (low) to the accent (high).
export const chartCells = (samples: number[], columns: number) => {
  const peak = Math.max(1, ...samples)
  const level = (v: number) => Math.min(4, Math.ceil((v / peak) * 4))
  const words = new Uint32Array(columns * 3)
  for (let x = 0; x < columns; x += 1) {
    const a = level(samples[x * 2] ?? 0)
    const c = level(samples[x * 2 + 1] ?? 0)
    // An empty bucket pair draws a faint baseline, so the chart stays visible.
    const isEmpty = a === 0 && c === 0
    const fg = parseInt((isEmpty ? BASELINE : mix(DEEP, ACCENT, Math.max(a, c) / 4)).slice(1), 16)
    words.set([isEmpty ? brailleCell(1, 1) : brailleCell(a, c), fg, TERMINAL_BG], x * 3)
  }
  return base64(new Uint8Array(words.buffer))
}

// The same chart as text, for surfaces with no Raster.
export const sparkText = (samples: number[], columns: number) => {
  const peak = Math.max(1, ...samples)
  return Array.from({ length: columns }, (_, x) => {
    const v = Math.max(samples[x * 2] ?? 0, samples[x * 2 + 1] ?? 0)
    return SPARK[Math.max(1, Math.min(8, Math.ceil((v / peak) * 8)))] ?? ' '
  }).join('')
}

