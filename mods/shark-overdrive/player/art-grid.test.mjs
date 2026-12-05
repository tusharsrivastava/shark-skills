// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { albumOf, coverUrl, gridOf } from './art-grid.mjs'

test('grid averages two by two', () => {
  const rgba = Buffer.alloc(16 * 16 * 4)
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const white = (x + y) % 2 === 1 ? 255 : 0
      rgba.set([white, white, white, 255], (y * 16 + x) * 4)
    }
  }
  const grid = gridOf(rgba)
  assert.equal(grid.length, 8)
  for (const row of grid) {
    assert.equal(row.length, 8)
    for (const cell of row) assert.equal(cell, '#808080')
  }
})

test('grid keeps the position of each block', () => {
  const rgba = Buffer.alloc(16 * 16 * 4)
  for (let y = 0; y < 2; y++) for (let x = 14; x < 16; x++) rgba.set([255, 0, 16, 255], (y * 16 + x) * 4)
  const grid = gridOf(rgba)
  assert.equal(grid[0][7], '#ff0010')
  assert.equal(grid[0][0], '#000000')
  assert.equal(grid[7][7], '#000000')
})

test('grid needs 16 by 16 pixels', () => {
  assert.throws(() => gridOf(Buffer.alloc(10)), RangeError)
})

test('album comes from the lofijazz url only', () => {
  assert.equal(albumOf('https://purrplecat-audio.pages.dev/audio/moon/03-night.mp3'), 'moon')
  assert.equal(albumOf('https://other.example/audio/moon/03-night.mp3'), null)
  assert.equal(albumOf('https://purrplecat-audio.pages.dev/other'), null)
})

test('cover url joins the base and the album', () => {
  assert.equal(coverUrl('moon', 'https://lofijazz.com/assets/covers/'), 'https://lofijazz.com/assets/covers/moon-96.webp')
})
