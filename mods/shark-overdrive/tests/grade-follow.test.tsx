import { describe, expect, mock, test } from 'claude-code/testing'

// Seen 2026-12-01: "grading…" stayed in the pane. A plugin reload kept the stored state and dropped the timers, so
// nothing read the grade again after the background run ended.
const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const

const grade = (more: object) => ({
  overall: { score: 99, grade: 'A+' },
  dimensions: [{ name: 'quality', score: 99, grade: 'A+', reason: '' }],
  at: 1,
  notVerified: [],
  ...more,
})
const RUNNING = grade({ stale: true, running: true })

type Use = Parameters<typeof mock.clock>[0]

/** A session in /w with the kit in /kit: `answer` is what `state` prints as the grade, `state` is what the mod stored. */
const session = (on: Use, answer: () => object, running: string | null) => {
  const state: Record<string, unknown> = {
    grades: { shape: 'grades-1', value: { repos: [{ name: 'w', path: '/w' }], byPath: { '/w': RUNNING }, running, tab: 'overview' } },
  }
  let version = 1
  const asked: string[] = []
  on('state.get', (_, e) => ({ value: { value: state[e.key], version } }) as never)
  on('state.set', (_, e) => {
    state[e.key] = (e as { value: unknown }).value
    version += 1
    return { value: { isSet: true, version } } as never
  })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('tests.json') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('tool.register', () => ({ value: { tool: 'x' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const isState = e.argv.includes('state')
    const isGrade = isState || e.argv.includes('grade')
    if (isGrade) asked.push(e.argv.join(' '))
    const last = answer() as { running?: boolean }
    const stdout = isState ? JSON.stringify({ state: { grade: { grade: last, running: last.running === true, since: null, skip: null } } }) : isGrade ? JSON.stringify({ grade: last }) : ''
    return { value: { exitCode: isGrade ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { asked }
}
// The mod's timers run on the mocked clock; the time left is real work of the engine (mounts, a session start), about
// 2 s each when the machine is idle. Under load one test passed the 5 s default once (T-20261202-45c6).
const ROOM = { timeoutMs: 20_000 }

const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}

describe('a background grade that runs while the pane loses its timers', () => {
  // Both stored marks: the kit's run in the last answer, and the pane's own read that the reload stopped.
  for (const running of [null, '/w']) {
    test(`a reload with the pane open reads the grade until it is new (own read ${running === null ? 'ended' : 'stopped'})`, ROOM, async ($, on) => {
      const clock = mock.clock(on)
      let now: object = RUNNING
      const { asked } = session(on, () => now, running)
      on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
      const ui = await $.ui.mount(PANE)
      expect((await ui.find({ type: 'Text', text: /grading…/ }))?.text).toContain('grading…')
      await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
      await settle(clock)
      now = grade({ stale: false })
      await clock.advance(5_000)
      await settle(clock)
      await ui.unmount()
      const after = await $.ui.mount(PANE)
      expect(await after.find({ type: 'Text', text: /grading…/ })).toBeUndefined()
      await after.unmount()
      const reads = asked.length
      expect(reads).toBeGreaterThan(1)
      await clock.advance(60_000)
      expect(asked.length).toBe(reads) // it stops at the new grade
    })
  }

  test('a start without the pane reads no grade', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    const { asked } = session(on, () => RUNNING, null)
    on('ui.panes', () => ({ value: [] }) as never)
    await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
    await clock.advance(20_000)
    expect(asked).toEqual([])
  })

  test('the pane opened during a run follows it too', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    let now: object = RUNNING
    const { asked } = session(on, () => now, null)
    on('ui.panes', () => ({ value: [] }) as never)
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    expect(asked.length).toBe(1)
    now = grade({ stale: false })
    await clock.advance(5_000)
    await settle(clock)
    expect(asked.length).toBe(2)
  })
})
