// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LIMITS, liveEntry, needsProbe, order, parsePlaylist, sourceOf, streamEntry } from './playlist.mjs'

const BASE = 'https://host.example/lists/a.m3u'

test('m3u parses titles and skips comments', () => {
  const text = '\uFEFF#EXTM3U\r\n\r\n#PLAYLIST:X\n# a credit line\n#EXTINF:113,Purrple Cat - Cozy\nhttps://h/a.mp3\n'
  const result = parsePlaylist(text, { base: BASE, ext: 'm3u' })
  assert.equal(result.title, 'X')
  assert.equal(result.skipped, 0)
  assert.equal(result.isHls, false)
  assert.deepEqual(result.entries, [
    { url: 'https://h/a.mp3', title: 'Cozy', artist: 'Purrple Cat', durationSec: 113, isLive: false },
  ])
})

test('m3u extinf applies to the next entry only', () => {
  const text = '#EXTINF:-1,Radio\nhttps://h/live\nhttps://h/plain/b.mp3\n'
  const { entries } = parsePlaylist(text, { base: BASE, ext: '.m3u' })
  assert.deepEqual(entries[0], { url: 'https://h/live', title: 'Radio', artist: null, durationSec: null, isLive: true })
  assert.deepEqual(entries[1], { url: 'https://h/plain/b.mp3', title: 'b.mp3', artist: null, durationSec: null, isLive: false })
})

test('relative entries resolve against the url or the folder', () => {
  assert.equal(parsePlaylist('b/c.mp3\n', { base: BASE, ext: 'm3u' }).entries[0].url, 'https://host.example/lists/b/c.mp3')
  assert.equal(parsePlaylist('b/c.mp3\n', { base: '/music/lists', ext: 'm3u' }).entries[0].url, '/music/lists/b/c.mp3')
  assert.equal(parsePlaylist('/abs/c.mp3\n', { base: '/music/lists', ext: 'm3u' }).entries[0].url, '/abs/c.mp3')
})

test('pls orders by n', () => {
  const text = '[playlist]\nFile2=https://h/two.mp3\nfile1=https://h/one.mp3\ntitle1=Artist - One\nLength2=-1\nLength1=60\nNumberOfEntries=2\n'
  const { entries, title } = parsePlaylist(text, { base: BASE, ext: 'pls' })
  assert.equal(title, null)
  assert.deepEqual(entries.map((e) => e.url), ['https://h/one.mp3', 'https://h/two.mp3'])
  assert.deepEqual(entries[0], { url: 'https://h/one.mp3', title: 'One', artist: 'Artist', durationSec: 60, isLive: false })
  assert.equal(entries[1].isLive, true)
  assert.equal(entries[1].durationSec, null)
})

test('content decides the type when the extension is unknown', () => {
  assert.equal(parsePlaylist('[playlist]\nFile1=https://h/x.mp3\n', { base: BASE, ext: '' }).entries.length, 1)
})

test('hls goes whole to ffmpeg', () => {
  const url = 'https://h/live/index.m3u8'
  const text = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg1.ts\n'
  const result = parsePlaylist(text, { base: url, ext: 'm3u8' })
  assert.equal(result.isHls, true)
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].url, url)
  assert.equal(result.entries[0].isLive, true)
  assert.equal(result.entries[0].durationSec, null)
})

test('other schemes are skipped and counted', () => {
  const text = 'ftp://h/a.mp3\nfile:///a.mp3\nhttps://h/ok.mp3\n'
  const result = parsePlaylist(text, { base: BASE, ext: 'm3u' })
  assert.equal(result.skipped, 2)
  assert.deepEqual(result.entries.map((e) => e.url), ['https://h/ok.mp3'])
})

test('no valid entry is playlist-empty', () => {
  for (const text of ['', '#EXTM3U\n', 'ftp://h/a.mp3\n']) {
    assert.throws(() => parsePlaylist(text, { base: BASE, ext: 'm3u' }), { code: 'playlist-empty' })
  }
})

test('too many entries or bytes is playlist-too-large', () => {
  assert.deepEqual(LIMITS, { bytes: 1_048_576, entries: 2000, fetchMs: 10_000, redirects: 5 })
  const many = Array.from({ length: 2001 }, (_, i) => `https://h/${i}.mp3`).join('\n')
  assert.throws(() => parsePlaylist(many, { base: BASE, ext: 'm3u' }), { code: 'playlist-too-large' })
  const exact = Array.from({ length: 2000 }, (_, i) => `https://h/${i}.mp3`).join('\n')
  assert.equal(parsePlaylist(exact, { base: BASE, ext: 'm3u' }).entries.length, 2000)
  assert.throws(() => parsePlaylist('#' + 'x'.repeat(LIMITS.bytes), { base: BASE, ext: 'm3u' }), { code: 'playlist-too-large' })
})

test('shuffle is a permutation', () => {
  assert.deepEqual(order(4, false), [0, 1, 2, 3])
  assert.deepEqual(order(0, true), [])
  let seed = 7
  const seeded = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
  const shuffled = order(4, true, seeded)
  assert.deepEqual([...shuffled].sort(), [0, 1, 2, 3])
})

test('lofijazz id gives the playlist url', () => {
  const base = 'https://lofijazz.com/playlists/'
  assert.deepEqual(sourceOf('lofijazz:the-whole-night', base), {
    kind: 'lofijazz',
    id: 'lofijazz:the-whole-night',
    location: `${base}the-whole-night.m3u8`,
  })
  assert.equal(sourceOf('lofijazz:../x', base), null)
})

test('sources are urls or absolute paths', () => {
  const base = 'https://lofijazz.com/playlists/'
  assert.deepEqual(sourceOf('https://x/a.m3u', base), { kind: 'playlist', id: 'https://x/a.m3u', location: 'https://x/a.m3u' })
  assert.deepEqual(sourceOf('/abs/a.pls', base), { kind: 'playlist', id: '/abs/a.pls', location: '/abs/a.pls' })
  assert.equal(sourceOf('lists/a.m3u', base), null)
  assert.equal(sourceOf('ftp://x/a.m3u', base), null)
  assert.equal(sourceOf('', base), null)
})

test('only an http entry with no length needs a probe', () => {
  const [bare, timed, live, local] = [
    parsePlaylist('http://h/a\n', { base: BASE, ext: 'm3u' }).entries[0],
    parsePlaylist('#EXTINF:113,A\nhttp://h/a\n', { base: BASE, ext: 'm3u' }).entries[0],
    parsePlaylist('#EXTINF:-1,A\nhttp://h/a\n', { base: BASE, ext: 'm3u' }).entries[0],
    parsePlaylist('a.mp3\n', { base: '/music', ext: 'm3u' }).entries[0],
  ]
  assert.deepEqual([bare, timed, live, local].map(needsProbe), [true, false, false, false])
})

test('a live entry takes the stream name only when it has no title', () => {
  const [bare, named] = parsePlaylist('http://h/a\n#EXTINF:0,Mine\nhttp://h/b\n', { base: BASE, ext: 'm3u' }).entries
  assert.deepEqual(liveEntry(bare, 'Test FM'), { url: 'http://h/a', title: 'Test FM', artist: null, durationSec: null, isLive: true })
  assert.equal(liveEntry(named, 'Test FM').title, 'Mine')
  assert.equal(liveEntry(bare, null).title, 'a')
})

test('a stream entry is titled by the name or the last path segment', () => {
  assert.equal(streamEntry('http://h/x/lofi?k=1', null).title, 'lofi')
  assert.deepEqual(streamEntry('http://h/lofi', 'Lofi'), { url: 'http://h/lofi', title: 'Lofi', artist: null, durationSec: null, isLive: true })
})
