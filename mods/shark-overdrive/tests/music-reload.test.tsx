import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import { PANE, PID, PLAYER, ok, player, settle, status, verbOf } from './music-harness'
import { MUTED } from '../src/ui/palette'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const ROOM = { timeoutMs: 20_000 }
const ON = { ...ROOM, options: { music: true } }
const OFF = { ...ROOM, options: { music: false } }
const POLL_MS = 2000
const SPIN_MS = 250
const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const SPINNER_HEAD = /^music\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/
const ENSURE_ARGV = ['node', PLAYER, 'ensure', '--playlist', 'lofijazz:the-whole-night', '--cache', '200']
const TICKS = {
  name: 'spinner-ticks',
  register(on: On) {
    on('clock.every', async ($, e, next) => {
      if (e.ms === 250) await $.ui.log('tick every')
      return next(e)
    })
    on('clock.after', async ($, e, next) => {
      if (e.ms === 250) await $.ui.log('tick after')
      return next(e)
    })
  },
}

type Fake = ReturnType<typeof player>
const statusRuns = (fake: Fake) => fake.runs.filter(r => verbOf(r) === 'status').length
const ticks = (fake: Fake) => fake.logs.filter(line => line.startsWith('tick ')).length

describe('the music part after an options reload', () => {
  test('an options reload with music on draws the status within one poll period and the poll runs', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    const ui = await $.ui.mount(PANE)
    await settle(clock)
    await ui.unmount()
    const after = await $.ui.mount(PANE)
    expect((await after.find({ type: 'Text', text: /^music/ }))?.text).not.toBe('music  —')
    expect(await after.find({ type: 'Text', text: 'Cozy' })).toBeDefined()
    await after.unmount()
    fake.say(`${JSON.stringify(status({ volume: 41 }))}\n`)
    await settle(clock)
    const watched = await $.ui.mount(PANE)
    expect(await watched.find({ type: 'Text', text: 'vol ▰▰▰▰▱▱▱▱▱▱ 41' })).toBeDefined()
    await watched.unmount()
    expect(fake.spawns).toHaveLength(1)
    expect(statusRuns(fake)).toBe(0)
  })

  test('an options reload that turns music on runs one ensure with the settings', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount(PANE)
      await settle(clock)
      await ui.unmount()
    }
    await clock.advance(2 * POLL_MS)
    expect(fake.runs.filter(r => verbOf(r) === 'ensure').map(r => r.argv)).toEqual([ENSURE_ARGV])
  })

  test('an options reload shows the spinner until the first answer', { ...ON, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => 'hang')
    const ui = await $.ui.mount(PANE)
    await settle(clock)
    await ui.unmount()
    await clock.advance(4 * SPIN_MS)
    const after = await $.ui.mount(PANE)
    expect((await after.find({ type: 'Text', text: /^music/ }))?.text).toMatch(SPINNER_HEAD)
    await after.unmount()
    expect(ticks(fake)).toBeGreaterThan(0)
  })

  test('an options reload that turns music on registers /shark-music', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount(PANE)
      await settle(clock)
      await ui.unmount()
    }
    expect(fake.commands).toEqual(['shark-music'])
  })

  test('a session start with the board drawn runs one ensure', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    await clock.advance(2 * POLL_MS)
    await settle(clock)
    await ui.unmount()
    expect(fake.runs.filter(r => verbOf(r) === 'ensure')).toHaveLength(1)
  })

  test('an options reload with music off runs no player and no spinner clock', { ...OFF, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount(PANE)
      await clock.advance(2 * POLL_MS)
      await settle(clock)
      expect(await ui.find({ type: 'Text', text: /^music/ })).toBeUndefined()
      await ui.unmount()
    }
    expect(fake.runs).toHaveLength(1)
    expect(fake.runs[0]).toMatchObject({ argv: ['node', PLAYER, 'send', 'leave', PID], timeoutMs: 1000 })
    expect(ticks(fake)).toBe(0)
  })
})

describe('the music part while the answer is not known', () => {
  test('the music part shows music and one muted spinner frame and no other row', ON, async ($, on) => {
    const clock = mock.clock(on)
    player(on, () => 'hang')
    await $.session.start(START)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    const heads = await ui.findAll({ type: 'Text', text: /^music/ })
    expect(heads.map(t => t.text)).toHaveLength(1)
    expect(heads[0]?.text).toMatch(SPINNER_HEAD)
    expect(heads[0]?.props.color).toBe(MUTED)
    expect(await ui.find({ key: 'music-toggle' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Music by Purrple Cat · purrplecat.com' })).toBeUndefined()
    await ui.unmount()
  })

  test('the spinner frame moves on every 250 ms while the answer is not known', { ...ON, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => 'hang')
    await $.session.start(START)
    await settle(clock)
    const frameNow = async () => {
      const ui = await $.ui.mount(PANE)
      const text = (await ui.find({ type: 'Text', text: /^music/ }))?.text ?? ''
      await ui.unmount()
      return FRAMES.indexOf(text.slice(-1))
    }
    const first = await frameNow()
    await clock.advance(SPIN_MS)
    const second = await frameNow()
    expect(first).toBeGreaterThanOrEqual(0)
    expect(second).toBe((first + 1) % FRAMES.length)
    expect(ticks(fake)).toBeGreaterThan(0)
  })

  test('the spinner clock stops at the first answer and the normal view draws', { ...ON, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, run => (verbOf(run) === 'ensure' ? 'hang' : ok(status())))
    await $.session.start(START)
    await settle(clock)
    await clock.advance(2 * SPIN_MS)
    const spinning = await $.ui.mount(PANE)
    expect((await spinning.find({ type: 'Text', text: /^music/ }))?.text).toMatch(SPINNER_HEAD)
    await spinning.unmount()
    await $.command.run({ command: 'shark-music', args: 'status', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } })
    await settle(clock)
    const drawn = await $.ui.mount(PANE)
    expect(await drawn.find({ type: 'Text', text: 'Cozy' })).toBeDefined()
    await drawn.unmount()
    const atAnswer = ticks(fake)
    await clock.advance(10 * SPIN_MS)
    expect(ticks(fake)).toBe(atAnswer)
  })
})
