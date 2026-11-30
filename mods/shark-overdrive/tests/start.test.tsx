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

describe('operator marker at start', () => {
  const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const

  test('a marker that the kit writes after session.start turns the mode on', async ($, on) => {
    const clock = mock.clock(on)
    let marker = ''
    let shown = ''
    on('command.register', () => ({ value: { command: 'x' } }))
    on('tool.register', () => ({ value: { tool: 'x' } }))
    on('session.root', () => ({ value: '/repo' }))
    on('session.id', () => ({ value: 's1' }))
    on('process.run', () => ({ value: { exitCode: 0, stdout: '.git/shark-health/operator.json\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
    on('fs.read', () => { if (marker === '') throw new Error('ENOENT'); return { value: marker } })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.render', { component: 'StatusLine' }, ($, e) => {
      shown = String(e.props.text)
      const { Text } = $.ui.resolve(e)
      return <Text>ok</Text>
    })
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const first = await $.ui.mount({ ...STATUS })
    expect(shown).toContain('operator off')
    await first.unmount()
    marker = '{"session_id":"s1","source":"startup","at":1}'
    await clock.advance(1000)
    const second = await $.ui.mount({ ...STATUS })
    expect(shown).toContain('mode:direct')
    await second.unmount()
  })
})
