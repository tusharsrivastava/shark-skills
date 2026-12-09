// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cacheName, capBytes, evictionPlan } from './cache-plan.mjs'

const MB = 1_000_000
/** @param {string} name @param {number} mb @param {number} mtimeMs */
const file = (name, mb, mtimeMs) => ({ name, size: mb * MB, mtimeMs })

test('evicts least recent first', () => {
  const files = [file('c.mp3', 40, 3), file('a.mp3', 90, 1), file('b.mp3', 60, 2)]
  assert.deepEqual(evictionPlan(files, 200 * MB, 20 * MB, []), ['a.mp3'])
})

test('play refreshes the order', () => {
  const files = [file('a.mp3', 100, 9), file('b.mp3', 100, 5)]
  assert.deepEqual(evictionPlan(files, 200 * MB, 20 * MB, []), ['b.mp3'])
})

test('shrink keeps the playing file', () => {
  const files = [file('a.mp3', 40, 1), file('b.mp3', 40, 2), file('c.mp3', 40, 3)]
  const plan = evictionPlan(files, 50 * MB, 0, ['/cache/a.mp3'])
  assert.deepEqual(plan, ['b.mp3', 'c.mp3'])
})

test('nothing is removed when everything fits', () => {
  assert.deepEqual(evictionPlan([file('a.mp3', 10, 1)], 50 * MB, 10 * MB, []), [])
})

test('cap off removes every file that is not kept', () => {
  const files = [file('a.mp3', 1, 1), file('b.mp3', 1, 2)]
  assert.deepEqual(evictionPlan(files, 0, 0, ['b.mp3']), ['a.mp3'])
})

test('cap setting gives bytes', () => {
  assert.equal(capBytes('off'), 0)
  assert.equal(capBytes('50'), 50 * MB)
  assert.equal(capBytes('100'), 100 * MB)
  assert.equal(capBytes('200'), 200 * MB)
  assert.equal(capBytes('7'), 0)
})

test('cache name comes from the last two segments of a lofijazz url', () => {
  assert.equal(cacheName('https://purrplecat-audio.pages.dev/audio/moon/03-night.mp3'), 'moon-03-night.mp3')
  assert.equal(cacheName('https://other.example/audio/moon/03-night.mp3'), null)
  assert.equal(cacheName('https://purrplecat-audio.pages.dev/audio/moon/..%2Fx.mp3'), null)
  assert.equal(cacheName('https://purrplecat-audio.pages.dev/audio/moon/a.txt'), null)
  assert.equal(cacheName('not a url'), null)
})
