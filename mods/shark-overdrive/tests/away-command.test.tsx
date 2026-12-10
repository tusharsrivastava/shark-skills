import { describe, expect, test } from 'claude-code/testing'
import { away, say } from './away-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const TYPED = { command: 'shark-away', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as const
const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const

/** Draws the status line once and gives its text. The `ui.render` hook beneath the mod is set by `watchStatus`. */
const shown = { text: '' }
const watchStatus = (on: Parameters<Parameters<typeof test>[1]>[1]) =>
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    shown.text = String(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>ok</Text>
  })
async function badge($: Parameters<Parameters<typeof test>[1]>[0]) {
  await (await $.ui.mount({ ...STATUS })).unmount()
  return shown.text
}

describe('away command and status badge', () => {
  test('B17 on, status and off run the kit; the badge shows while on', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    watchStatus(on)
    await $.session.start(START)
    expect(await badge($)).not.toContain('away')

    expect((await $.command.run({ ...TYPED, args: 'on' })).text).toContain('Away mode is on since 2026-12-10T20:00:00.000Z')
    expect(await badge($)).toContain('away')

    const status = (await $.command.run({ ...TYPED, args: 'status' })).text
    expect(status).toContain('allow 2')
    expect(status).toContain('queued 1')

    const off = (await $.command.run({ ...TYPED, args: 'off' })).text
    expect(off).toBe('# Away mode digest\n\nallow 2')
    expect(await badge($)).not.toContain('away')

    const verbs = fake.runs.map(run => run.args.join(' '))
    expect(verbs).toContain('on')
    expect(verbs).toContain('status --json')
    expect(verbs).toContain('off')
  })

  test('B17 on passes an until time to the kit', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    await $.session.start(START)
    await $.command.run({ ...TYPED, args: 'on --until 2026-12-11T06:00:00Z' })
    expect(fake.runs.some(run => run.args.join(' ') === 'on --until 2026-12-11T06:00:00Z')).toBe(true)
  })

  test('B17 a wrong word gives the usage', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), false)
    await $.session.start(START)
    expect((await $.command.run({ ...TYPED, args: 'fly' })).text).toBe('Usage: /shark-away on [--until <ISO time>], off, status.')
    expect(fake.runs.some(run => run.args[0] === 'fly')).toBe(false)
  })
})
