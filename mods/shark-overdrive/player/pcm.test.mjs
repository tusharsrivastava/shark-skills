// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowedBytes, BYTE_RATE, clampVolume, LEAD_SEC, scaleSamples } from './pcm.mjs'

/** @param {number[]} samples */
const pcmOf = (samples) => {
  const buf = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => buf.writeInt16LE(s, i * 2))
  return buf
}
/** @param {Buffer} buf */
const samplesOf = (buf) => Array.from({ length: buf.length / 2 }, (_, i) => buf.readInt16LE(i * 2))

test('pacing lead bounded', () => {
  assert.equal(BYTE_RATE, 176_400)
  assert.equal(LEAD_SEC, 0.4)
  assert.equal(allowedBytes(0), 70_560)
  assert.equal(allowedBytes(1), 246_960)
  assert.equal(allowedBytes(1.00001) % 4, 0)
  assert.equal(allowedBytes(-5), 70_560)
})

test('volume scales samples', () => {
  assert.deepEqual(samplesOf(scaleSamples(pcmOf([12000, -32768, 1234, 3, -3]), 50)), [6000, -16384, 617, 2, -1])
  assert.deepEqual(samplesOf(scaleSamples(pcmOf([-32768, 32767]), 100)), [-32768, 32767])
  assert.deepEqual(samplesOf(scaleSamples(pcmOf([1234, -1234]), 0)), [0, 0])
})

test('scaling returns a new buffer', () => {
  const input = pcmOf([100])
  const output = scaleSamples(input, 100)
  assert.notEqual(input, output)
  assert.deepEqual(samplesOf(input), [100])
})

test('volume clamps to an integer from 0 to 100', () => {
  assert.equal(clampVolume(150), 100)
  assert.equal(clampVolume(-5), 0)
  assert.equal(clampVolume(49.6), 50)
  assert.equal(clampVolume(Number.NaN), 0)
})
