import { describe, expect, mock, test } from 'claude-code/testing'

// Seen 2026-11-30 in real sessions: the board never opened at start (the open ran inside a drawing, where the engine
// refuses a state write), and the status line kept "operator off" when the kit's hook wrote the marker late.

const SESSION_MODE = { plugin: 'shark-overdrive', component: 'SessionMode', requestId: 'session-mode', props: { modes: [] }, surface: 'terminal' } as const
const FULL = { columns: 180, rows: 50, isFullscreen: true }

describe('open at start', () => {
  test('fullscreen: opens one time, after the drawing', { options: { panesOnStartup: true } }, async ($, on) => {
    const clock = mock.clock(on)
    const opened: string[] = []
    on('ui.open', (_, e) => { opened.push(e.id); return { value: { isPlaced: true } } })
    on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
    const ui = await $.ui.mount({ ...SESSION_MODE, viewport: FULL })
    await clock.advance(100)
    expect(opened).toEqual(['shark-board'])
    await ui.unmount()
    const again = await $.ui.mount({ ...SESSION_MODE, viewport: FULL })
    await clock.advance(100)
    expect(opened).toEqual(['shark-board'])
    await again.unmount()
  })

  test('a failed open is tried again at the next drawing', { options: { panesOnStartup: true } }, async ($, on) => {
    const clock = mock.clock(on)
    let calls = 0
    on('ui.open', () => { calls += 1; if (calls === 1) throw new Error('no surface'); return { value: { isPlaced: true } } })
    on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount({ ...SESSION_MODE, viewport: FULL })
      await clock.advance(100)
      await ui.unmount()
    }
    expect(calls).toBe(2)
  })

  test('the main screen: stays closed', { options: { panesOnStartup: true } }, async ($, on) => {
    const clock = mock.clock(on)
    let calls = 0
    on('ui.open', () => { calls += 1; return { value: { isPlaced: true } } })
    const ui = await $.ui.mount({ ...SESSION_MODE, viewport: { ...FULL, isFullscreen: false } })
    await clock.advance(100)
    expect(calls).toBe(0)
    await ui.unmount()
  })
})
