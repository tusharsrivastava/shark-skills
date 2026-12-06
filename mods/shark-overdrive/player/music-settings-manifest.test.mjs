// @ts-check
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'))
const settings = manifest.userConfig

test('the music settings are in the manifest', () => {
  assert.equal(settings.music.type, 'boolean')
  assert.equal(settings.music.default, false)
  assert.equal(settings.musicPlaylist.type, 'string')
  assert.equal(settings.musicPlaylist.default, 'lofijazz:the-whole-night')
  assert.equal(settings.musicPlaylist.options, undefined)
  assert.equal(settings.musicCache.type, 'string')
  assert.deepEqual(settings.musicCache.options, ['off', '50', '100', '200'])
  assert.equal(settings.musicCache.default, '200')
  assert.equal(settings.musicView.type, 'string')
  assert.deepEqual(settings.musicView.options, ['full', 'compact'])
  assert.equal(settings.musicView.default, 'full')
})
