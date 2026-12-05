import { expect, mock, test } from 'claude-code/testing'
import { PANE, ok, pixels, player, settle, status } from './music-harness'

const RGBA = '/data/music/art/night.rgba'

test('the mod reads no player file', { options: { music: true, reader: 'text' } }, async ($, on) => {
  const clock = mock.clock(on)
  const fake = player(on, () => ok(status({ art: { png: '/data/music/art/night.png', rgba: RGBA, album: 'night' } })))
  fake.files[RGBA] = pixels()
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await settle(clock)
  await clock.advance(4000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'music-next' })
  await ui.press({ key: 'music-toggle' })
  await ui.unmount()
  await $.command.run({ command: 'shark-music', args: 'status', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } })
  await $.session.end({ reason: 'other', sessionId: 's1', resume: {} } as never)
  const player_files = fake.reads.filter(entry => entry.includes('/music/'))
  expect(player_files.filter(entry => !entry.startsWith('read '))).toEqual([])
  expect(new Set(player_files)).toEqual(new Set([`read ${RGBA} as bytes`]))
})
