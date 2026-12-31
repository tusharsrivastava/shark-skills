import { describe, expect, test } from 'claude-code/testing'

import { config } from '../src/register'

type Field = { key: string; kind: 'pick' | 'toggle'; choices: string[]; fallback: string | boolean }

const FIELDS: Field[] = [
  { key: 'statusLine', kind: 'pick', choices: ['shark', 'shark+command', 'command'], fallback: 'shark' },
  { key: 'spinnerVerbs', kind: 'toggle', choices: [], fallback: true },
  { key: 'tips', kind: 'toggle', choices: [], fallback: true },
  { key: 'theme', kind: 'pick', choices: ['deep-water', 'off'], fallback: 'deep-water' },
  { key: 'panesOnStartup', kind: 'toggle', choices: [], fallback: false },
  { key: 'icons', kind: 'pick', choices: ['nerd', 'plain'], fallback: 'nerd' },
  { key: 'renderDiagrams', kind: 'toggle', choices: [], fallback: true },
  { key: 'reader', kind: 'pick', choices: ['auto', 'typeset', 'text'], fallback: 'auto' },
  { key: 'readerShowFiles', kind: 'toggle', choices: [], fallback: true },
  { key: 'layout', kind: 'pick', choices: ['auto', 'compact', 'wide', 'mini'], fallback: 'auto' },
  { key: 'music', kind: 'toggle', choices: [], fallback: false },
  { key: 'musicCache', kind: 'pick', choices: ['off', '50', '100', '200'], fallback: '200' },
  { key: 'musicView', kind: 'pick', choices: ['full', 'compact'], fallback: 'full' },
]
const DOCK_SECTIONS_DEFAULT = 'session,health,waiting'

const WRONG_TYPE = { pick: [42, true, null, ['shark']], toggle: ['true', 1, null] }
const read = (key: string, value: unknown) => (config({ [key]: value } as never) as Record<string, unknown>)[key]

test('config gives one value for each field of the manifest and no other', () => {
  expect(Object.keys(config({})).sort()).toEqual([...FIELDS.map(f => f.key), 'awayJudgeModel', 'dockSections', 'musicPlaylist', 'slack', 'slackOwner', 'slackChannels', 'slackAllow', 'slackApprovers', 'slackParallel', 'slackTriageSkills'].sort())
})

for (const field of FIELDS) {
  describe(`config field ${field.key}`, () => {
    test('a missing value gives the default', () => {
      expect(read(field.key, undefined)).toBe(field.fallback)
    })

    test('a wrong type gives the default', () => {
      for (const value of WRONG_TYPE[field.kind]) expect(read(field.key, value)).toBe(field.fallback)
    })

    if (field.kind === 'pick') {
      test('a value outside its choices gives the default', () => {
        expect(read(field.key, 'not-a-choice')).toBe(field.fallback)
      })
    }

    test('a valid value is kept', () => {
      for (const value of field.kind === 'toggle' ? [true, false] : field.choices) expect(read(field.key, value)).toBe(value)
    })
  })
}

describe('config field dockSections', () => {
  test('a missing value gives the default', () => {
    expect(read('dockSections', undefined)).toBe(DOCK_SECTIONS_DEFAULT)
  })

  test('a wrong type gives the default', () => {
    for (const value of [42, true, null, ['session']]) expect(read('dockSections', value)).toBe(DOCK_SECTIONS_DEFAULT)
  })

  test('any string is kept, also one that is not in the choices of the manifest', () => {
    for (const value of ['waiting,session', 'lanes,session', 'nonsense', '']) expect(read('dockSections', value)).toBe(value)
  })
})

describe('config field musicPlaylist', () => {
  const DEFAULT = 'lofijazz:the-whole-night'

  test('a missing value gives the default', () => {
    expect(read('musicPlaylist', undefined)).toBe(DEFAULT)
  })

  test('a wrong type gives the default', () => {
    for (const value of [42, true, null, ['a']]) expect(read('musicPlaylist', value)).toBe(DEFAULT)
  })

  test('any string is kept, a path and a URL too', () => {
    for (const value of ['/w/a.m3u', 'https://x/a.pls', 'nonsense']) expect(read('musicPlaylist', value)).toBe(value)
  })
})

describe('config field slackParallel', () => {
  test('B19 an absent value gives 2', () => {
    expect(read('slackParallel', undefined)).toBe(2)
  })

  test('B21 config: slackParallel under 1 is read as 1', () => {
    for (const value of [0, -3, Number.NaN, 'x', null, true]) expect(read('slackParallel', value)).toBe(1)
  })

  test('a whole number from 1 up is kept, a fraction is cut', () => {
    expect([read('slackParallel', 1), read('slackParallel', 3), read('slackParallel', 2.9)]).toEqual([1, 3, 2])
  })
})

describe('config field slackTriageSkills', () => {
  test('an absent or wrong value gives the empty list text, a text is kept', () => {
    expect([read('slackTriageSkills', undefined), read('slackTriageSkills', 7), read('slackTriageSkills', 'a,b')]).toEqual(['', '', 'a,b'])
  })
})
