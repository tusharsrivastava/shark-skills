#!/usr/bin/env node
// @ts-check
/**
 * Test double of ffplay. Reads PCM from stdin and logs each read as a JSON line in FAKE_FF_LOG:
 * time (ms since epoch), byte count, and the smallest and largest sample. Exits 0 at the end of the input.
 */
import { appendFileSync } from 'node:fs'

const logPath = process.env.FAKE_FF_LOG
const log = (/** @type {object} */ line) => {
  if (logPath) appendFileSync(logPath, JSON.stringify({ p: 'ffplay', pid: process.pid, ...line }) + '\n')
}

log({ ev: 'start' })
process.stdin.on('data', (/** @type {Buffer} */ chunk) => {
  let min = 32767
  let max = -32768
  for (let i = 0; i + 1 < chunk.length; i += 2) {
    const s = chunk.readInt16LE(i)
    if (s < min) min = s
    if (s > max) max = s
  }
  log({ ev: 'read', t: Date.now(), n: chunk.length, min, max })
})
process.stdin.on('end', () => {
  log({ ev: 'end' })
  process.exit(0)
})
process.stdin.on('error', () => process.exit(1))
