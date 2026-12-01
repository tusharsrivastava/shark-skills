import { describe, expect, mock, test } from 'claude-code/testing'

// Seen 2026-12-01: in an idle session the grade's age stayed "1s ago" three minutes after the grade. The age is made
// when the pane draws, and nothing drew it again.
const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const

describe('the pane in an idle session', () => {
  test('draws again while it is open, so that an age moves, and stops when it closes', async ($, on) => {
    const clock = mock.clock(on)
    let draws = 0
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => {
      if (e.key === 'grades') draws += 1 // one read for each drawing
      return { value: { value: undefined, version: 1 } }
    })
    const ui = await $.ui.mount(PANE)
    const first = draws
    await clock.advance(29_000)
    expect(draws).toBe(first)
    await clock.advance(1_000)
    expect(draws).toBe(first * 2)
    await clock.advance(30_000)
    expect(draws).toBe(first * 3) // one timer, not one more for each drawing
    await ui.unmount()
    await clock.advance(30_000)
    const closed = draws
    await clock.advance(300_000)
    expect(draws).toBe(closed)
  })
})
