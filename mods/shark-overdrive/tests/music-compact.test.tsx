import { describe, expect, mock, test } from 'claude-code/testing'
import { PANE, ok, pixels, player, settle, status, type Reply } from './music-harness'
import { musicRows, musicView } from '../src/model/music'
import { AMBER, BRIGHT, MUTED, STEEL, VIOLET } from '../src/ui/palette'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const FULL = { options: { music: true } }
const COMPACT = { options: { music: true, musicView: 'compact' } }
const WIDTH_39 = { ...PANE, props: { ...PANE.props, bodyColumns: 43 } }
const WIDTH_27 = { ...PANE, props: { ...PANE.props, bodyColumns: 31 } }
const TITLE = 'Riding My Bike to the End of the World'
const TRACK_OF = { index: 0, title: TITLE, artist: 'Purrple Cat', durationSec: 113, positionSec: 73, isLive: false }
const IDLE = { state: 'idle', track: null, volume: 20, source: { id: 'lofijazz:the-whole-night', kind: 'lofijazz', title: 'The whole night', tracks: 23 } } as const
const CREDIT = 'Music by Purrple Cat'

type Ui = Awaited<ReturnType<Parameters<Parameters<typeof test>[1]>[0]['ui']['mount']>>

async function board($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], reply: () => Reply, pane: typeof PANE = PANE) {
  const clock = mock.clock(on)
  const fake = player(on, reply)
  const saved: Array<[string, unknown]> = []
  on('config.list', () => ({ value: [] }))
  on('config.set', (_, e) => { saved.push([e.key, e.value]); return { value: e.value } })
  fake.files['/data/music/art/night.rgba'] = pixels()
  await $.session.start(START)
  await settle(clock)
  return { saved, ui: await $.ui.mount(pane) }
}
const row = (ui: Ui, text: RegExp | string) => ui.find({ type: 'Text', text })
const colours = async (ui: Ui, text: string) => (await ui.findAll({ type: 'Text', text })).map(t => t.props.color)
const all = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(t => t.text)
const playing = (over = {}) => ok(status({ track: TRACK_OF, volume: 20, ...over }))

describe('the idle view', () => {
  test('idle shows the playlist and a hint', FULL, async ($, on) => {
    const { ui } = await board($, on, () => ok(status(IDLE)))
    const head = await row(ui, /^♪ /)
    expect(head?.text).toBe('♪ The whole night · lofijazz · 23 tracks')
    expect(await colours(ui, '♪')).toContain(VIOLET)
    expect(await colours(ui, 'The whole night')).toContain(BRIGHT)
    expect((await ui.find({ key: 'music-toggle' }))?.props.label).toBe('▶ play')
    expect((await ui.find({ key: 'music-next' }))?.props.label).toBe('» next')
    expect((await ui.find({ key: 'music-toggle' }))?.props.dimColor).toBe(true)
    expect(await row(ui, 'vol 20')).toBeDefined()
    expect(await colours(ui, '20')).toContain(STEEL)
    const texts = await all(ui)
    const music = texts.slice(texts.indexOf(head?.text))
    expect(music.filter(t => /[━■—]/.test(t ?? ''))).toEqual([])
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  })

  test('idle names a user playlist', FULL, async ($, on) => {
    const { ui } = await board($, on, () => ok(status({ ...IDLE, source: { id: '/w/a.m3u', kind: 'playlist', title: 'My mix', tracks: 1 } })))
    expect((await row(ui, /^♪ /))?.text).toBe('♪ My mix · 1 track')
    await ui.unmount()
  })

  test('idle error replaces the hint', FULL, async ($, on) => {
    const { ui } = await board($, on, () => ok(status({ ...IDLE, error: { code: 'track-failed', text: 'Gone wrong' } })))
    expect(await colours(ui, 'Gone wrong')).toContain(AMBER)
    expect((await row(ui, /^♪ /))?.text).toBe('♪ The whole night · lofijazz · 23 tracks')
    expect(await ui.find({ key: 'music-toggle' })).toBeUndefined()
    expect(await row(ui, /^vol /)).toBeUndefined()
    await ui.unmount()
  })
})

describe('the full view', () => {
  test('full view has the collapse button', FULL, async ($, on) => {
    const { ui } = await board($, on, () => playing())
    const buttons = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('music-'))
    expect(buttons.map(b => b.key)).toEqual(['music-toggle', 'music-next', 'music-vol-down', 'music-vol-up', 'music-view'])
    expect(buttons[4]?.props.label).toBe('▴')
    expect(buttons[4]?.props.hotkey).toBe('z')
    expect(await row(ui, CREDIT + ' · purrplecat.com')).toBeDefined()
    await ui.unmount()
  })
})

describe('the compact view', () => {
  test('compact view has two rows', COMPACT, async ($, on) => {
    const { ui } = await board($, on, () => playing())
    expect((await row(ui, /^▶ Riding/))?.text).toBe(`▶ ${TITLE}`)
    expect(await row(ui, ' 1:13 / 1:53')).toBeDefined()
    expect((await ui.find({ key: 'music-view' }))?.props.label).toBe('▾')
    expect((await row(ui, /^━+╸─+ vol 20/))?.text).toMatch(/^[━╸─]+ vol 20 · Music by Purrple Cat$/)
    expect(await row(ui, /^vol /)).toBeUndefined()
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect(await row(ui, CREDIT + ' · purrplecat.com')).toBeUndefined()
    expect(await ui.find({ key: 'music-toggle' })).toBeUndefined()
    await ui.unmount()
  })

  test('compact paused is muted', COMPACT, async ($, on) => {
    const { ui } = await board($, on, () => playing({ state: 'paused' }))
    expect(await colours(ui, '▮▮')).toContain(AMBER)
    const cells = await colours(ui, '━')
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.every(c => c === MUTED || c === undefined)).toBe(true)
    expect(cells).toContain(MUTED)
    await ui.unmount()
  })

  test('compact long title keeps the time', COMPACT, async ($, on) => {
    const title = 'T'.repeat(80)
    const { ui } = await board($, on, () => playing({ track: { ...TRACK_OF, title } }), WIDTH_39)
    expect((await row(ui, /^▶ T+$/))?.props.wrap).toBe('truncate-end')
    expect((await ui.find({ key: 'music-compact-title' }))?.props.flexShrink).toBe(1)
    expect((await ui.find({ key: 'music-compact-time' }))?.props.flexShrink).toBe(0)
    expect(await row(ui, ' 1:13 / 1:53')).toBeDefined()
    expect((await ui.find({ key: 'music-view' }))?.props.label).toBe('▾')
    await ui.unmount()
  })

  test('compact keeps the credit when narrow', COMPACT, async ($, on) => {
    const { ui } = await board($, on, () => playing(), WIDTH_27)
    expect((await row(ui, /Purrple Cat$/ ))?.text).toMatch(/^[━╸─]{4} · Music by Purrple Cat$/)
    expect((await all(ui)).some(t => t?.includes('vol'))).toBe(false)
    await ui.unmount()
  })

  test('compact error keeps the credit', COMPACT, async ($, on) => {
    const { ui } = await board($, on, () => playing({ error: { code: 'track-failed', text: 'Gone wrong' } }))
    expect(await colours(ui, 'Gone wrong')).toContain(AMBER)
    expect((await row(ui, /^Gone wrong · Music by/))?.text).toBe('Gone wrong · Music by Purrple Cat')
    expect((await all(ui)).some(t => t?.includes('vol'))).toBe(false)
    await ui.unmount()
  })
})

describe('the view toggle', () => {
  test('z toggles the view setting', FULL, async ($, on) => {
    const { saved, ui } = await board($, on, () => playing())
    await ui.press({ key: 'music-view' })
    expect(saved).toEqual([['shark-overdrive.musicView', 'compact']])
    await ui.unmount()
  })

  test('z toggles the view setting back', COMPACT, async ($, on) => {
    const { saved, ui } = await board($, on, () => playing())
    await ui.press({ key: 'music-view' })
    expect(saved).toEqual([['shark-overdrive.musicView', 'full']])
    await ui.unmount()
  })

  test('z needs the board focus', FULL, async ($, on) => {
    const { saved, ui } = await board($, on, () => playing())
    expect((await ui.find({ key: 'music-view' }))?.props.hotkey).toBe('z')
    expect(await ui.findAll({ type: 'Client' })).toEqual([])
    expect(saved).toEqual([])
    await ui.unmount()
  })
})

describe('the row count', () => {
  test('row count follows the view', () => {
    const idle = musicView({ kind: 'status', status: status(IDLE) })
    const playingView = musicView({ kind: 'status', status: status() })
    expect(musicRows(idle, null, 'full')).toBe(2)
    expect(musicRows(idle, null, 'compact')).toBe(2)
    expect(musicRows(playingView, null, 'compact')).toBe(2)
    expect(musicRows(playingView, null, 'full')).toBe(4)
  })
})
