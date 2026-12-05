#!/usr/bin/env node
// @ts-check
/**
 * Test double of ffmpeg. Decodes when argv has `s16le`; writes art when the last argument ends in `.png` or `.rgba`.
 * Env: FAKE_FF_LOG (file for JSON lines), FAKE_FF_SECONDS (default 5), FAKE_FF_SAMPLE (default 12000),
 * FAKE_FF_FOREVER=1 (never ends), FAKE_FF_DECODE_EXIT (exit code after the PCM), FAKE_FF_ART_FAIL (`embedded` or `all`).
 */
import { appendFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const logPath = process.env.FAKE_FF_LOG
const log = (/** @type {object} */ line) => {
  if (logPath) appendFileSync(logPath, JSON.stringify({ p: 'ffmpeg', pid: process.pid, ...line }) + '\n')
}
const BYTE_RATE = 176_400
const last = argv[argv.length - 1] ?? ''
const input = argv[argv.indexOf('-i') + 1] ?? ''

function writeArt() {
  const fail = process.env.FAKE_FF_ART_FAIL
  log({ ev: 'art', input, out: last, vf: argv[argv.indexOf('-vf') + 1] })
  if (fail === 'all' || (fail === 'embedded' && !input.endsWith('.webp'))) process.exit(1)
  if (last.endsWith('.png')) writeFileSync(last, Buffer.from('fake-png'))
  else writeFileSync(last, Buffer.alloc(512, 0x80))
  process.exit(0)
}

function decode() {
  log({ ev: 'start', source: input, ss: argv.includes('-ss') ? argv[argv.indexOf('-ss') + 1] : null })
  const seconds = Number(process.env.FAKE_FF_SECONDS ?? 5)
  const forever = process.env.FAKE_FF_FOREVER === '1'
  const frame = Buffer.alloc(4)
  frame.writeInt16LE(Number(process.env.FAKE_FF_SAMPLE ?? 12000), 0)
  frame.writeInt16LE(Number(process.env.FAKE_FF_SAMPLE ?? 12000), 2)
  const chunk = Buffer.alloc(65_536)
  for (let i = 0; i < chunk.length; i += 4) frame.copy(chunk, i)
  let left = forever ? Infinity : seconds * BYTE_RATE
  process.stdout.on('error', () => process.exit(1))
  const pump = () => {
    while (left > 0) {
      const part = chunk.subarray(0, Math.min(chunk.length, left))
      left -= part.length
      if (!process.stdout.write(part)) {
        process.stdout.once('drain', pump)
        return
      }
    }
    process.stdout.write('', () => process.exit(Number(process.env.FAKE_FF_DECODE_EXIT ?? 0)))
  }
  pump()
}

if (argv.includes('s16le')) decode()
else if (last.endsWith('.png') || last.endsWith('.rgba')) writeArt()
else process.exit(2)
