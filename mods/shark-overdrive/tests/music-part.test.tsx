import { describe, expect, mock, test } from 'claude-code/testing'
import { DOWN, PANE, ok, pixels, player, settle, status, verbOf, type Reply } from './music-harness'
import { DEFAULT_SECTIONS, parseSections } from '../src/model/board'
import { AMBER } from '../src/ui/palette'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const ON = { options: { music: true } }
const TEXT = { options: { music: true, reader: 'text' } }
const RGBA = '/data/music/art/night.rgba'
const ART = { png: '/data/music/art/night.png', rgba: RGBA, album: 'night' }
const FULL = '████████'

type Fake = ReturnType<typeof player>
type Ui = Awaited<ReturnType<Parameters<Parameters<typeof test>[1]>[0]['ui']['mount']>>

/** Starts a session whose first player answer is `first`, then draws the board. */
async function board($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], reply: (verb: string, n: number) => Reply, term?: string) {
  const clock = mock.clock(on)
  let n = 0
  const fake = player(on, run => reply(verbOf(run), (n += 1)), undefined, term)
  await $.session.start(START)
  await settle(clock)
  return { clock, fake, draw: () => $.ui.mount(PANE) }
}
const verbs = (fake: Fake) => fake.runs.map(verbOf)
const texts = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(t => t.text)

describe('the music part of the SESSION block', () => {
  test('music part below the line', ON, async ($, on) => {
    const { draw } = await board($, on, () => ok(status({ art: null })))
    const ui = await draw()
    const all = await texts(ui)
    const at = (text: string) => all.findIndex(t => t === text)
    expect(all[at('Cozy') - 1]).toMatch(/^─+$/)
    expect(at(' changed  no git')).toBeLessThan(at('Cozy') - 1)
    expect(at('Cozy')).toBeGreaterThan(-1)
    expect(all.findIndex(t => /^▶ .{0,} 1:05 \/ 1:53$/.test(t))).toBe(at('Cozy') + 2)
    expect(at('vol ▰▰▰▰▰▰▰▱▱▱ 70')).toBeGreaterThan(at('Cozy'))
    expect(at('Music by Purrple Cat · purrplecat.com')).toBeGreaterThan(at('vol ▰▰▰▰▰▰▰▱▱▱ 70'))
    expect((await ui.find({ key: 'music-toggle' }))?.props.label).toBe('▮▮')
    await ui.unmount()
  })

  test('music off draws no line', async ($, on) => {
    const clock = mock.clock(on)
    player(on, () => DOWN)
    await $.session.start(START)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: /^music / })).toBeUndefined()
    expect(await ui.find({ type: 'Button', text: 'next' })).toBeUndefined()
    await ui.unmount()
  })

  test('music adds no section', ON, async () => {
    expect(parseSections('session,health,waiting')).toEqual(['session', 'health', 'waiting'])
    expect(parseSections('music,session')).toEqual(['session'])
    expect(DEFAULT_SECTIONS).toEqual(['session', 'health', 'waiting'])
  })

  test('widget line has no music part', ON, async ($, on) => {
    const { fake } = await board($, on, () => ok(status()))
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' } })
    expect(await ui.find({ type: 'Text', text: /music/ })).toBeUndefined()
    expect(await ui.find({ key: 'music-toggle' })).toBeUndefined()
    expect(verbs(fake)).toEqual(['ensure'])
    await ui.unmount()
  })

  test('daemon down text', ON, async ($, on) => {
    const { draw } = await board($, on, () => DOWN)
    const ui = await draw()
    expect(await ui.find({ type: 'Text', text: 'music  stopped' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Music stopped. Run /shark-music play.' })).toBeDefined()
    await ui.unmount()
  })

  test('a failed run shows unreadable', ON, async ($, on) => {
    const { draw } = await board($, on, () => 'reject')
    const ui = await draw()
    expect(await ui.find({ type: 'Text', text: 'Music status unreadable.' })).toBeDefined()
    await ui.unmount()
  })

  for (const code of ['track-failed', 'a-code-the-mod-does-not-list']) {
    test(`error text is drawn as given: ${code}`, ON, async ($, on) => {
      const { draw } = await board($, on, () => ok(status({ error: { code: code as never, text: 'T' } })))
      const ui = await draw()
      const error = await ui.findAll({ type: 'Text', text: /^T$/ })
      expect(error.map(t => t.props.color)).toContain(AMBER)
      const all = await texts(ui)
      const vol = all.findIndex(t => t.startsWith('vol '))
      expect(all.indexOf('Cozy')).toBeGreaterThan(-1)
      expect(all.indexOf('T')).toBeGreaterThan(all.indexOf('Cozy'))
      expect(vol).toBeGreaterThan(all.indexOf('T'))
      expect(all.indexOf('Music by Purrple Cat · purrplecat.com')).toBeGreaterThan(vol)
      expect(all.some(t => /\d:\d\d \/ /.test(t))).toBe(false)
      expect(await ui.find({ key: 'music-toggle' })).toBeDefined()
      await ui.unmount()
    })
  }
})

describe('the keys of the music part', () => {
  test('m toggles and starts', ON, async ($, on) => {
    const { fake, draw } = await board($, on, verb => ok(status({ state: verb === 'send pause' ? 'paused' : 'playing' })))
    fake.runs.length = 0
    const ui = await draw()
    await ui.press({ key: 'music-toggle' })
    await ui.press({ key: 'music-toggle' })
    expect(verbs(fake)).toEqual(['send pause', 'send play'])
    await ui.unmount()
  })

  test('m starts the player when the answer is down', ON, async ($, on) => {
    const { fake, draw } = await board($, on, (verb, n) => (n === 1 ? DOWN : ok(status({ state: verb === 'send play' ? 'playing' : 'idle' }))))
    fake.runs.length = 0
    const ui = await draw()
    await ui.press({ key: 'music-toggle' })
    expect(verbs(fake)).toEqual(['ensure', 'send play'])
    expect((await ui.find({ key: 'music-toggle' }))?.props.label).toBe('▮▮')
    await ui.unmount()
  })

  test('m plays when the state is idle', ON, async ($, on) => {
    const { fake, draw } = await board($, on, () => ok(status({ state: 'idle' })))
    fake.runs.length = 0
    const ui = await draw()
    await ui.press({ key: 'music-toggle' })
    expect(verbs(fake)).toEqual(['send play'])
    await ui.unmount()
  })

  test('n and volume keys', ON, async ($, on) => {
    const { fake, draw } = await board($, on, () => ok(status({ volume: 95 })))
    fake.runs.length = 0
    const ui = await draw()
    await ui.press({ key: 'music-next' })
    await ui.press({ key: 'music-vol-down' })
    await ui.press({ key: 'music-vol-up' })
    expect(verbs(fake)).toEqual(['send next', 'send volume 85', 'send volume 100'])
    await ui.unmount()
  })

  test('a down answer sends no volume and no next', ON, async ($, on) => {
    const { fake, draw } = await board($, on, () => DOWN)
    fake.runs.length = 0
    const ui = await draw()
    await ui.press({ key: 'music-vol-down' })
    await ui.press({ key: 'music-next' })
    expect(verbs(fake)).toEqual([])
    await ui.unmount()
  })

  test('keys need the board focus', ON, async ($, on) => {
    const { draw } = await board($, on, () => ok(status()))
    const ui = await draw()
    const hotkeys = (await ui.findAll({ type: 'Button' })).map(b => b.props.hotkey)
    expect(hotkeys).toEqual(expect.arrayContaining(['m', 'n', '[', ']']))
    expect(await ui.findAll({ type: 'Client' })).toEqual([])
    await ui.unmount()
  })
})

describe('the poll of the music part', () => {
  test('status polls only while the board shows', ON, async ($, on) => {
    const { clock, fake, draw } = await board($, on, () => ok(status()))
    const polls = () => verbs(fake).filter(v => v === 'status').length
    fake.shown.value = true
    await clock.advance(2000)
    await settle(clock)
    await clock.advance(2000)
    await settle(clock)
    expect(polls()).toBe(2)
    fake.shown.value = false
    await clock.advance(6000)
    await settle(clock)
    expect(polls()).toBe(2)
    fake.shown.value = true
    const ui = await draw()
    await ui.press({ key: 'music-next' })
    expect(polls()).toBe(2)
    await ui.unmount()
  })
})

describe('the album art', () => {
  test('half blocks without pictures', TEXT, async ($, on) => {
    const { fake, draw } = await board($, on, () => ok(status({ art: ART })))
    fake.files[RGBA] = pixels([[0, 0, 255, 0, 0], [1, 0, 255, 0, 0], [0, 1, 0, 0, 255], [1, 1, 0, 0, 255]])
    const ui = await draw()
    expect(await ui.findAll({ type: 'Text', text: FULL })).toHaveLength(3)
    const first = await ui.find({ type: 'Text', text: /^▀$/ })
    expect(first?.props.color).toBe('#ff0000')
    expect(first?.props.backgroundColor).toBe('#0000ff')
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  })

  test('bad rgba gives no art', TEXT, async ($, on) => {
    const { fake, draw } = await board($, on, () => ok(status({ art: ART })))
    for (const file of ['reject', pixels([], 100)]) {
      fake.files[RGBA] = file
      const ui = await draw()
      expect(await ui.find({ type: 'Text', text: FULL })).toBeUndefined()
      expect(await ui.find({ type: 'Image' })).toBeUndefined()
      await ui.unmount()
    }
  })

  test('pictures follow the reader rule: auto in kitty', { options: { music: true, reader: 'auto' } }, async ($, on) => {
    const { draw } = await board($, on, () => ok(status({ art: ART })), 'xterm-kitty')
    const ui = await draw()
    expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('album art')
    expect(await ui.find({ type: 'Text', text: FULL })).toBeUndefined()
    await ui.unmount()
  })

  test('pictures follow the reader rule: typeset in any terminal', { options: { music: true, reader: 'typeset' } }, async ($, on) => {
    const { draw } = await board($, on, () => ok(status({ art: ART })), 'xterm')
    const ui = await draw()
    expect(await ui.find({ type: 'Image' })).toBeDefined()
    await ui.unmount()
  })

  test('auto in a plain terminal draws half blocks', { options: { music: true, reader: 'auto' } }, async ($, on) => {
    const { fake, draw } = await board($, on, () => ok(status({ art: ART })), 'xterm')
    fake.files[RGBA] = pixels()
    const ui = await draw()
    expect(await ui.findAll({ type: 'Text', text: FULL })).toHaveLength(4)
    await ui.unmount()
  })
})
