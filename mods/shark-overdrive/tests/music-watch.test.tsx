import { describe, expect, mock, test } from 'claude-code/testing'
import { DOWN, PANE, PLAYER, ok, player, settle, status, verbOf } from './music-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const ON = { options: { music: true } }
const PLAY_ARGV = ['node', PLAYER, 'play', '--playlist', 'lofijazz:the-whole-night', '--cache', '200']
const WATCH_TAIL = [PLAYER, 'watch']

const line = (title: string) => `${JSON.stringify(status({ track: { index: 0, title, artist: 'X', durationSec: 100, positionSec: 1, isLive: false } }))}\n`

type Fake = ReturnType<typeof player>
const statusRuns = (fake: Fake) => fake.runs.filter(r => verbOf(r) === 'status')
const watchSpawns = (fake: Fake) => fake.spawns.filter(s => s.argv.slice(1).join(' ') === WATCH_TAIL.join(' '))

describe('the status stream of the music part', () => {
  test('the watch replaces the poll', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    await clock.advance(10_000)
    await settle(clock)
    expect(watchSpawns(fake)).toHaveLength(1)
    expect(fake.spawns).toHaveLength(1)
    expect(fake.spawns[0]?.env?.CLAUDE_PID).toBeDefined()
    expect(statusRuns(fake)).toEqual([])
  })

  test('watch lines are split across pieces', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    const titleNow = async () => {
      const ui = await $.ui.mount(PANE)
      const found = (await ui.findAll({ type: 'Text' })).map(t => t.text)
      await ui.unmount()
      return ['Cozy', 'A', 'B', 'C'].filter(title => found.includes(title))
    }
    expect(await titleNow()).toEqual(['Cozy'])
    fake.say(line('A') + line('B'))
    await settle(clock)
    expect(await titleNow()).toEqual(['B'])
    const third = line('C')
    fake.say(third.slice(0, 20))
    await settle(clock)
    expect(await titleNow()).toEqual(['B'])
    fake.say(third.slice(20))
    await settle(clock)
    expect(await titleNow()).toEqual(['C'])
    expect(fake.logs.filter(text => text.includes('music watch'))).toEqual([])
  })

  test('watch end shows stopped', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    fake.end(3)
    await settle(clock)
    await clock.advance(10_000)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: 'music  stopped' })).toBeDefined()
    await ui.unmount()
    expect(fake.spawns).toHaveLength(1)
  })

  test('play starts a new watch', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, run => (verbOf(run) === 'play' ? ok(status({ state: 'playing' })) : ok(status())))
    await $.session.start(START)
    await settle(clock)
    fake.end(3)
    await settle(clock)
    fake.runs.length = 0
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'music-toggle' })
    await settle(clock)
    await ui.unmount()
    expect(fake.runs.map(r => r.argv)).toEqual([PLAY_ARGV])
    expect(fake.spawns).toHaveLength(2)
  })

  test('the play command starts a new watch', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    fake.end(3)
    await settle(clock)
    await $.command.run({ command: 'shark-music', args: 'play', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } })
    await settle(clock)
    expect(fake.spawns).toHaveLength(2)
  })

  for (const [name, reply] of [['no watch without a status', DOWN], ['no watch when the ensure run fails', 'reject']] as const) {
    test(name, ON, async ($, on) => {
      const clock = mock.clock(on)
      const fake = player(on, () => reply)
      await $.session.start(START)
      await settle(clock)
      await clock.advance(10_000)
      expect(fake.spawns).toEqual([])
    })
  }

  test('one watch for each copy', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount(PANE)
      await ui.unmount()
    }
    await $.command.run({ command: 'shark-music', args: 'play', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } })
    await settle(clock)
    expect(fake.spawns).toHaveLength(1)
  })

  test('the watch runs on while the board is hidden', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    fake.shown.value = false
    await $.session.start(START)
    await settle(clock)
    fake.say(line('Hidden'))
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: 'Hidden' })).toBeDefined()
    await ui.unmount()
    expect(fake.spawns).toHaveLength(1)
  })
})
