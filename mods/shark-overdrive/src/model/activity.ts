import type { Activity } from '../../types'
// Sonar: tool calls per 10-second bucket, drawn as a one-row braille chart
// (a Raster in the terminal) or as block characters elsewhere. Pure functions.

export const BUCKET_MS = 10_000
export const KEEP_BUCKETS = 360 // one hour

export const bucketOf = (ms: number) => Math.floor(ms / BUCKET_MS)

// The last `count` buckets, oldest first.
export const samplesOf = (activity: Activity, count: number) => {
  const now = bucketOf(Date.now())
  return Array.from({ length: count }, (_, i) => activity[String(now - count + 1 + i)] ?? 0)
}
