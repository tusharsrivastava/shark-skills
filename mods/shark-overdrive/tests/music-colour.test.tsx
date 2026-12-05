import { describe, expect, mock, test } from 'claude-code/testing'
import { PANE, ok, pixels, player, settle, status, type Reply } from './music-harness'
import { CORAL, MUTED, STEEL, TRACK, VIOLET } from '../src/ui/palette'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const ON = { options: { music: true } }
const TYPESET = { options: { music: true, reader: 'typeset' } }
const TEXT = { options: { music: true, reader: 'text' } }
const RGBA = '/data/music/art/night.rgba'
const ART = { png: '/data/music/art/night.png', rgba: RGBA, album: 'night' }
const NARROW = { ...PANE, props: { ...PANE.props, bodyColumns: 43 } }
const TRACK_OF = { index: 0, title: 'Cozy', artist: 'Purrple Cat', durationSec: 113, positionSec: 65, isLive: false }

const TITLE = /^(Cozy|Song|T+)( · X)?$/
const PROGRESS = /^(▶|▮▮|■) .*(\d:\d\d \/ \d:\d\d| ● LIVE)$/
const VOLUME = /^vol /
const CREDIT = /^Music by /

type Ui = Awaited<ReturnType<Parameters<Parameters<typeof test>[1]>[0]['ui']['mount']>>

async function board($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], reply: () => Reply, pane: typeof PANE | typeof NARROW = PANE) {
  const clock = mock.clock(on)
  const fake = player(on, reply)
  fake.files[RGBA] = pixels()
  await $.session.start(START)
  await settle(clock)
  return $.ui.mount(pane)
}
const row = async (ui: Ui, text: RegExp) => ui.find({ type: 'Text', text })
const parts = async (ui: Ui, text: string) => (await ui.findAll({ type: 'Text', text: new RegExp(`^${text}$`) })).map(t => t.props)

describe('the music part draws layout B', () => {
  test('long title keeps the time', ON, async ($, on) => {
    const title = 'T'.repeat(80)
    const ui = await board($, on, () => ok(status({ track: { ...TRACK_OF, title } })), NARROW)
    const first = await row(ui, TITLE)
    expect(first?.props.wrap).toBe('truncate-end')
    expect(first?.text).toBe(title)
    const second = await row(ui, PROGRESS)
    expect(second?.text).toMatch(/ 1:05 \/ 1:53$/)
    expect(second?.text).not.toContain('TT')
    await ui.unmount()
  })

  test('live shows the badge', ON, async ($, on) => {
    const ui = await board($, on, () => ok(status({ track: { ...TRACK_OF, isLive: true, durationSec: null } })))
    const second = (await row(ui, PROGRESS))?.text
    expect(second).toMatch(/ ● LIVE$/)
    expect(second).not.toMatch(/━/)
    expect((await parts(ui, ' ● LIVE'))[0]?.color).toBe(CORAL)
    expect((await parts(ui, '─+')).map(p => p.color)).toContain(TRACK)
    await ui.unmount()
  })

  test('volume bar and shuffle', ON, async ($, on) => {
    const ui = await board($, on, () => ok(status({ volume: 60, shuffle: true })))
    expect((await row(ui, VOLUME))?.text).toBe('vol ▰▰▰▰▰▰▱▱▱▱ 60 ⇄')
    const full = await ui.findAll({ type: 'Text', text: /^▰$/ })
    expect(full).toHaveLength(6)
    expect(full.every(t => t.props.color === VIOLET)).toBe(true)
    const empty = await ui.findAll({ type: 'Text', text: /^▱$/ })
    expect(empty).toHaveLength(4)
    expect(empty.every(t => t.props.color === TRACK)).toBe(true)
    expect((await parts(ui, ' 60'))[0]?.color).toBe(STEEL)
    expect((await parts(ui, ' ⇄'))[0]?.color).toBe(VIOLET)
    await ui.unmount()
  })

  test('lofijazz credit row', ON, async ($, on) => {
    const ui = await board($, on, () => ok(status()))
    expect((await row(ui, TITLE))?.text).toBe('Cozy')
    expect((await row(ui, CREDIT))?.text).toBe('Music by Purrple Cat · purrplecat.com')
    expect((await parts(ui, 'Purrple Cat'))[0]?.color).toBe(VIOLET)
    expect((await parts(ui, 'Music by '))[0]?.color).toBe(MUTED)
    await ui.unmount()
  })

  test('user track shows the artist and no credit', ON, async ($, on) => {
    const ui = await board($, on, () => ok(status({ credit: null, track: { ...TRACK_OF, title: 'Song', artist: 'X' } })))
    expect((await row(ui, TITLE))?.text).toBe('Song · X')
    expect((await parts(ui, ' · X'))[0]?.color).toBe(STEEL)
    expect(await row(ui, CREDIT)).toBeUndefined()
    await ui.unmount()
  })

  test('narrow row keeps icon and time', TEXT, async ($, on) => {
    const ui = await board($, on, () => ok(status({ art: ART })), { ...PANE, props: { ...PANE.props, bodyColumns: 24 } })
    expect((await row(ui, PROGRESS))?.text).toBe('▶  1:05 / 1:53')
    await ui.unmount()
  })

  test('picture terminal mood follows the art', TYPESET, async ($, on) => {
    const ui = await board($, on, () => ok(status({ art: ART })))
    expect(await ui.find({ type: 'Image' })).toBeDefined()
    const full = await ui.findAll({ type: 'Text', text: /^▰$/ })
    expect(full).toHaveLength(7)
    expect(full.every(t => t.props.color !== VIOLET)).toBe(true)
    await ui.unmount()
  })

  test('the keys carry the symbols', ON, async ($, on) => {
    const ui = await board($, on, () => ok(status()))
    const keys = await Promise.all(['music-toggle', 'music-next', 'music-vol-down', 'music-vol-up'].map(async key => (await ui.find({ key }))?.props))
    expect(keys.map(p => p?.label)).toEqual(['▮▮', '»', '−', '+'])
    expect(keys.every(p => p?.dimColor === true)).toBe(true)
    await ui.unmount()
  })
})
