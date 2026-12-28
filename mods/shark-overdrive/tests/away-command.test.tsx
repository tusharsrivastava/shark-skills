import { describe, expect, test, type TestBody } from 'claude-code/testing'
import { away, say } from './away-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const TYPED = { command: 'shark-presence', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as const
const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const

/** Draws the status line once and gives its text. The `ui.render` hook beneath the mod is set by `watchStatus`. */
const shown = { text: '' }
const watchStatus = (on: Parameters<TestBody>[1]) =>
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    shown.text = String(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>ok</Text>
  })
async function badge($: Parameters<TestBody>[0]) {
  await (await $.ui.mount({ ...STATUS })).unmount()
  return shown.text
}

describe('presence command and status badge', () => {
  test('B17 R3 away, no word and off run the kit; the badge shows while away', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    watchStatus(on)
    await $.session.start(START)
    expect(await badge($)).not.toContain('away')

    expect((await $.command.run({ ...TYPED, args: 'away' })).text).toBe('Presence: away since 2026-12-10T20:00:00.000Z.')
    expect(await badge($)).toContain('away')

    const status = (await $.command.run({ ...TYPED, args: '' })).text
    expect(status).toContain('Presence: away since')
    expect(status).toContain('allow 2')
    expect(status).toContain('queued 1')

    const off = (await $.command.run({ ...TYPED, args: 'off' })).text
    expect(off).toBe('# Away mode digest\n\nallow 2')
    expect(await badge($)).not.toContain('away')

    const verbs = fake.runs.map(run => run.args.join(' '))
    expect(verbs).toContain('on')
    expect(verbs).toContain('status --json')
    expect(verbs).toContain('off --json')
  })

  test('away-command: /shark-presence away turns on this session only', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    watchStatus(on)
    await $.session.start(START)
    await $.command.run({ ...TYPED, args: 'away' })
    await $.command.run({ ...TYPED, args: 'off' })
    const calls = fake.runs.filter(run => ['on', 'status', 'off'].includes(run.args[0] ?? ''))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every(run => run.session === 's1')).toBe(true)
  })

  test('B17 R3 away passes an until time to the kit', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    await $.session.start(START)
    await $.command.run({ ...TYPED, args: 'away --until 2026-12-11T06:00:00Z' })
    expect(fake.runs.some(run => run.args.join(' ') === 'on --until 2026-12-11T06:00:00Z')).toBe(true)
  })

  test('D-20261228-0561 away shows the backup notice of the kit', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    fake.state.notice = 'Backup push is off.'
    await $.session.start(START)
    expect((await $.command.run({ ...TYPED, args: 'away' })).text).toBe('Presence: away since 2026-12-10T20:00:00.000Z. Backup push is off.')
  })

  test('B17 a wrong word gives the usage', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    await $.session.start(START)
    expect((await $.command.run({ ...TYPED, args: 'fly' })).text).toBe('Usage: /shark-presence [away [--until <ISO time>]|standby|off]. No word: shows the state.')
    expect(fake.runs.some(run => run.args[0] === 'fly')).toBe(false)
  })

  test('R3 R7 standby judges this session own asks with no kit flag, shows the badge, and off leaves it', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    on('mcp.call', () => ({ value: { isError: false, content: [{ type: 'text', text: '{}' }] } }) as never)
    watchStatus(on)
    await $.session.start(START)
    expect((await $.command.run({ ...TYPED, args: 'standby' })).text).toContain('Presence: standby.')
    expect(await badge($)).toContain('standby')
    expect(fake.runs.some(run => run.args[0] === 'on')).toBe(false)
    expect((await $.command.run({ ...TYPED, args: 'off' })).text).toBe('Presence: here.')
    expect(await badge($)).not.toContain('standby')
    expect(fake.runs.some(run => run.args[0] === 'off')).toBe(false)
  })

  // Decision D-20261211-1fe1: away and standby are never on at the same time.
  test('D-20261211-1fe1 standby turns away mode off first', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), true)
    on('mcp.call', () => ({ value: { isError: false, content: [{ type: 'text', text: '{}' }] } }) as never)
    watchStatus(on)
    await $.session.start(START)
    expect((await $.command.run({ ...TYPED, args: 'standby' })).text).toContain('Presence: standby.')
    expect(fake.runs.some(run => run.args[0] === 'off')).toBe(true)
    const shown = await badge($)
    expect(shown).toContain('standby')
    expect(shown).not.toContain('away')
  })

  // Live check 2026-12-12: /reload-plugins made a new copy of the mod, and standby showed as here while the daemon kept it.
  // A copy that no session.start reached is how a reload looks in a test.
  const copyAfterReload = (on: Parameters<TestBody>[1], held: { standby: boolean; since: string } | undefined) => {
    away(on, () => say('allow', 'ok'), false)
    const roles: string[] = []
    on('state.get', (_, e, next) => (e.key === 'standby' ? ({ value: { value: held, version: 1 } } as never) : next(e)))
    on('mcp.call', (_, e) => {
      if (e.tool === 'role') roles.push((e.args as { role: string }).role)
      return { value: { isError: false, content: [{ type: 'text', text: '{}' }] } } as never
    })
    watchStatus(on)
    return roles
  }

  test('a new copy of the mod restores a held standby at its first draw and sets the channel role again', async ($, on) => {
    const roles = copyAfterReload(on, { standby: true, since: '2026-12-11T20:02:36.000Z' })
    await badge($)
    expect(await badge($)).toContain('standby')
    expect(roles).toEqual(['standby'])
  })

  test('a new copy of the mod with no held standby stays here and sets no role', async ($, on) => {
    const roles = copyAfterReload(on, undefined)
    await badge($)
    expect(await badge($)).not.toContain('standby')
    expect(roles).toEqual([])
  })
})
