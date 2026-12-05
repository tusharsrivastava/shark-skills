// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { albumOf, coverUrl } from './art-grid.mjs'

test('album comes from the lofijazz url only', () => {
  assert.equal(albumOf('https://purrplecat-audio.pages.dev/audio/moon/03-night.mp3'), 'moon')
  assert.equal(albumOf('https://other.example/audio/moon/03-night.mp3'), null)
  assert.equal(albumOf('https://purrplecat-audio.pages.dev/other'), null)
})

test('cover url joins the base and the album', () => {
  assert.equal(coverUrl('moon', 'https://lofijazz.com/assets/covers/'), 'https://lofijazz.com/assets/covers/moon-96.webp')
})
