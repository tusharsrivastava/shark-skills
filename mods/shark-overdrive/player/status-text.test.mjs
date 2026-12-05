// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { creditFor, errorOf } from './status-text.mjs'

test('credit only for the lofijazz host', () => {
  assert.deepEqual(creditFor('https://purrplecat-audio.pages.dev/audio/moon/03-night.mp3'), {
    text: 'Music by Purrple Cat',
    url: 'https://purrplecat.com',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  })
  assert.equal(creditFor('https://other/a.mp3'), null)
  assert.equal(creditFor('/local/a.mp3'), null)
})

test('no-backend text names the install', () => {
  assert.deepEqual(errorOf('no-backend', 'darwin'), {
    code: 'no-backend',
    text: 'Music needs ffplay and ffmpeg. Install: brew install ffmpeg',
  })
  assert.equal(errorOf('no-backend', 'linux').text, 'Music needs ffplay and ffmpeg. Install: sudo apt install ffmpeg')
  assert.equal(errorOf('no-backend', 'win32').text, 'Music needs ffplay and ffmpeg. Install: winget install ffmpeg')
  assert.equal(errorOf('no-backend', 'aix').text, 'Music needs ffplay and ffmpeg.')
})

test('each other code has the text of the spec', () => {
  assert.equal(errorOf('playlist-unreadable', 'darwin').text, 'The playlist did not load. The old list plays.')
  assert.equal(errorOf('playlist-empty', 'darwin').text, 'The playlist has no tracks.')
  assert.equal(errorOf('playlist-too-large', 'darwin').text, 'The playlist is too large.')
  assert.equal(errorOf('network', 'darwin').text, 'The network failed. The cache plays (when the cache stays).')
  assert.equal(errorOf('track-failed', 'darwin').text, 'Playback failed. Press m to try again.')
  assert.equal(errorOf('cache-failed', 'darwin').text, 'The cache is not writable. Streaming only.')
})
