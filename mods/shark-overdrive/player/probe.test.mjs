// @ts-check
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readStreamHeaders } from './probe.mjs'

const headers = (/** @type {Record<string, string>} */ h) => new Headers(h)

describe('readStreamHeaders', () => {
  test('audio that is not a playlist type is a stream type', () => {
    assert.equal(readStreamHeaders(headers({ 'content-type': 'audio/mpeg' })).isAudio, true)
    assert.equal(readStreamHeaders(headers({ 'content-type': 'audio/aacp; charset=x' })).isAudio, true)
  })

  test('playlist types, text and a missing type are not a stream type', () => {
    for (const type of ['audio/x-mpegurl', 'audio/mpegurl', 'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/x-scpls', 'text/plain', 'application/octet-stream']) {
      assert.equal(readStreamHeaders(headers({ 'content-type': type })).isAudio, false, type)
    }
    assert.equal(readStreamHeaders(headers({})).isAudio, false)
  })

  test('an icy header, the name and the length are read', () => {
    const info = readStreamHeaders(headers({ 'icy-br': '128', 'icy-name': ' Lofi ', 'content-length': '5' }))
    assert.deepEqual(info, { isAudio: false, hasIcy: true, hasLength: true, name: 'Lofi' })
    assert.deepEqual(readStreamHeaders(headers({})), { isAudio: false, hasIcy: false, hasLength: false, name: null })
  })
})
