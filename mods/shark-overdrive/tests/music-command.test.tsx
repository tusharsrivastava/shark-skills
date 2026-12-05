import { describe, expect, mock, test } from 'claude-code/testing'
import { DOWN, PLAYER, ok, player, settle, status, verbOf } from './music-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const ON = { options: { music: true } }
const TYPED = { command: 'shark-music', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as const
const USAGE = 'Usage: /shark-music play, pause, next, volume N, playlist X, shuffle on or off, status.'

async function session(on: Parameters<typeof mock.clock>[0], $: { session: { start: (i: typeof START) => Promise<unknown> } }, reply: Parameters<typeof player>[1] = () => ok(status())) {
  const clock = mock.clock(on)
  const fake = player(on, reply)
  await $.session.start(START)
  await settle(clock)
  fake.runs.length = 0
  return fake
}

describe('the /shark-music command', () => {
  test('relative playlist argument resolves against the session root', ON, async ($, on) => {
    const fake = await session(on, $)
    for (const arg of ['lists/a.m3u', 'https://x/a.m3u', '/abs/a.pls', 'default', 'lofijazz:the-whole-night']) {
      await $.command.run({ ...TYPED, args: `playlist ${arg}` })
    }
    expect(fake.runs.map(r => r.argv.slice(2))).toEqual([
      ['send', 'playlist', '/w/lists/a.m3u'],
      ['send', 'playlist', 'https://x/a.m3u'],
      ['send', 'playlist', '/abs/a.pls'],
      ['send', 'playlist', 'default'],
      ['send', 'playlist', 'lofijazz:the-whole-night'],
    ])
  })

  test('command answers and usage', ON, async ($, on) => {
    const fake = await session(on, $)
    const summary = 'music  playing · vol 70 · Purrple Cat - Cozy  1:05 / 1:53'
    expect((await $.command.run({ ...TYPED, args: '' })).text).toBe(summary)
    expect((await $.command.run({ ...TYPED, args: 'status' })).text).toBe(summary)
    expect(fake.runs.map(verbOf)).toEqual(['status', 'status'])
    fake.runs.length = 0
    expect((await $.command.run({ ...TYPED, args: 'fly' })).text).toBe(USAGE)
    expect(fake.runs).toEqual([])
    await $.command.run({ ...TYPED, args: 'play' })
    expect(fake.runs.map(r => r.argv.slice(2).join(' '))).toEqual(['ensure --playlist lofijazz:the-whole-night --cache 200', 'send play'])
    expect(fake.runs[0]?.argv[1]).toBe(PLAYER)
  })

  test('other verbs go to send; a bad answer gives the usage; a down daemon gives its text', ON, async ($, on) => {
    const fake = await session(on, $, run => (verbOf(run) === 'send volume x' ? { exitCode: 2, stdout: '' } : verbOf(run) === 'send next' ? DOWN : ok(status())))
    await $.command.run({ ...TYPED, args: 'volume 50' })
    await $.command.run({ ...TYPED, args: 'shuffle on' })
    expect((await $.command.run({ ...TYPED, args: 'volume x' })).text).toBe(USAGE)
    expect((await $.command.run({ ...TYPED, args: 'next' })).text).toBe('Music stopped. Run /shark-music play.')
    expect(fake.runs.map(verbOf)).toEqual(['send volume 50', 'send shuffle on', 'send volume x', 'send next'])
  })
})
