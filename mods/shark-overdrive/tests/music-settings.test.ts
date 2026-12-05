import { describe, expect, test } from 'claude-code/testing'

import { config } from '../src/register'
import { FIELDS, FIELD_KEYS } from '../src/model/settings'

const MUSIC_KEYS = ['music', 'musicPlaylist', 'musicCache']
const OLD_KEYS = FIELDS.slice(0, 11).map(field => field.key)

describe('B47 the music settings', () => {
  test('music fields come last and keep the keys', () => {
    expect(FIELDS.slice(-3).map(field => field.key)).toEqual(MUSIC_KEYS)
    expect(FIELDS).toHaveLength(14)
    expect(FIELDS.slice(-3).every(field => field.group === 'music')).toBe(true)
    expect(OLD_KEYS).toEqual(['statusLine', 'spinnerVerbs', 'tips', 'theme', 'icons', 'panesOnStartup', 'layout', 'dockSections', 'reader', 'readerShowFiles', 'renderDiagrams'])
    expect(FIELD_KEYS.slice(0, 11)).toBe('123456789ab')
  })

  test('the fields have the pinned choices, defaults and labels', () => {
    const [music, playlist, cache] = FIELDS.slice(-3)
    expect(music).toMatchObject({ kind: 'toggle', choices: ['on', 'off'], fallback: false, label: 'Music player' })
    expect(playlist).toMatchObject({ kind: 'pick', choices: ['lofijazz:the-whole-night'], fallback: 'lofijazz:the-whole-night', anyText: true, label: 'Playlist' })
    expect(cache).toMatchObject({ kind: 'pick', choices: ['off', '50', '100', '200'], fallback: '200', label: 'Cache (MB)' })
  })

  test('config gives the three new keys', () => {
    expect(config({})).toMatchObject({ music: false, musicPlaylist: 'lofijazz:the-whole-night', musicCache: '200' })
  })
})

describe('G7 bad music values', () => {
  test('bad music values give the defaults', () => {
    const read = (key: string, value: unknown) => (config({ [key]: value } as never) as Record<string, unknown>)[key]
    for (const value of ['500', 'on', 200, true, null, ['200']]) expect(read('musicCache', value)).toBe('200')
    for (const value of ['yes', 1, null, 'on']) expect(read('music', value)).toBe(false)
    for (const value of [42, true, null, ['a']]) expect(read('musicPlaylist', value)).toBe('lofijazz:the-whole-night')
    for (const value of ['/w/a.m3u', 'https://x/a.pls', 'lofijazz:other']) expect(read('musicPlaylist', value)).toBe(value)
    for (const value of ['off', '50', '100', '200']) expect(read('musicCache', value)).toBe(value)
  })
})
