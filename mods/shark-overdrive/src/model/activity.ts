/** Sonar: the tool calls of each 10-second bucket, as pure functions. */
import type { Activity } from '../../types'

export const BUCKET_MS = 10_000
const HOUR_MS = 3_600_000
export const KEEP_BUCKETS = HOUR_MS / BUCKET_MS

/** Gives the number of the bucket that holds a time in milliseconds. */
export const bucketOf = (ms: number) => Math.floor(ms / BUCKET_MS)

/** Gives the call counts of the last `count` buckets, oldest first. */
export const samplesOf = (activity: Activity, count: number) => {
  const now = bucketOf(Date.now())
  return Array.from({ length: count }, (_, i) => activity[String(now - count + 1 + i)] ?? 0)
}
