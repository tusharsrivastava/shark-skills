import { describe, expect, mock, test } from 'claude-code/testing'
import { DOWN, PANE, PID, PLAYER, ok, player, settle, status, verbOf } from './music-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const END = (reason: string) => ({ reason, sessionId: 's1', resume: {} }) as never
const ON = { options: { music: true } }
const ENSURE_ARGV = ['node', PLAYER, 'ensure', '--playlist', 'lofijazz:the-whole-night', '--cache', '200']

describe('the music player at the start of a session', () => {
  test('music off starts nothing', async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => DOWN)
    await $.session.start(START)
    await settle(clock)
    await clock.advance(10_000)
    expect(fake.runs.map(r => r.argv)).toEqual([['node', PLAYER, 'send', 'leave', PID]])
    expect(fake.runs[0]?.timeoutMs).toBe(1000)
    expect(fake.commands).not.toContain('shark-music')
    await $.session.start(START)
    await settle(clock)
    expect(fake.runs).toHaveLength(2)
    expect(fake.runs.every(r => verbOf(r) === `send leave ${PID}`)).toBe(true)
  })

  test('off leave only when interactive', async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => DOWN)
    await $.session.start({ ...START, isInteractive: false })
    await settle(clock)
    expect(fake.runs).toEqual([])
  })

  test('non interactive session skips ensure', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start({ ...START, isInteractive: false })
    await settle(clock)
    await clock.advance(10_000)
    expect(fake.runs).toEqual([])
    expect(fake.spawns).toEqual([])
    expect(fake.commands).toContain('shark-music')
  })

  test('ensure runs with the settings', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    expect(fake.runs).toHaveLength(1)
    expect(fake.runs[0]?.argv).toEqual(ENSURE_ARGV)
    expect(fake.runs[0]?.timeoutMs).toBe(8000)
    expect(fake.runs[0]?.env?.CLAUDE_PID).toBe(PID)
    expect(fake.commands).toContain('shark-music')
  })

  test('a reload runs ensure again', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()))
    await $.session.start(START)
    await settle(clock)
    await $.session.start(START)
    await settle(clock)
    expect(fake.runs.filter(r => verbOf(r) === 'ensure')).toHaveLength(2)
  })

  test('session start does not wait for ensure', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => 'hang')
    await $.session.start(START)
    await settle(clock)
    expect(fake.runs).toHaveLength(1)
    const ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: 'Text', text: /^music/ }))?.text).toMatch(/^music\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/)
    await ui.unmount()
  })

  test('no plugin root runs nothing', ON, async ($, on) => {
    const clock = mock.clock(on)
    const fake = player(on, () => ok(status()), { CLAUDE_PID: PID })
    await $.session.start(START)
    await settle(clock)
    expect(fake.runs).toEqual([])
    expect(fake.logs.filter(line => line.includes('music ensure failed'))).toHaveLength(1)
  })
})

describe('the music player at the end of a session', () => {
  test('leave on the four reasons', ON, async ($, on) => {
    mock.clock(on)
    const fake = player(on, () => DOWN)
    for (const reason of ['prompt_input_exit', 'logout', 'other', 'unload']) await $.session.end(END(reason))
    expect(fake.runs.map(r => r.argv)).toEqual(Array(4).fill(['node', PLAYER, 'send', 'leave', PID]))
    expect(fake.runs.map(r => r.timeoutMs)).toEqual([1000, 1000, 1000, 1000])
  })

  test('clear keeps the pid', ON, async ($, on) => {
    mock.clock(on)
    const fake = player(on, () => DOWN)
    await $.session.end(END('clear'))
    await $.session.end(END('resume'))
    expect(fake.runs).toEqual([])
  })

  test('leave runs within the end bound', ON, async ($, on) => {
    mock.clock(on)
    const fake = player(on, () => 'reject')
    const done = await $.session.end(END('other'))
    expect(done).toEqual({ sessionId: 's1' })
    expect(fake.runs[0]?.timeoutMs).toBe(1000)
    expect(fake.logs.filter(line => line.includes('music send leave failed'))).toHaveLength(1)
  })
})
