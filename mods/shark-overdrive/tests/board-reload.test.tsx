import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const
const ROOM = { timeoutMs: 20_000 }
const SECTIONS = 'waiting,health,lanes,session'
const OPTIONS = { ...ROOM, options: { dockSections: SECTIONS } }
const LANE_MS = 15_000
const FOLLOW_MS = 5_000
const MINUTE_MS = 60_000
const TO_MINUTE_MS = 4_000
const real = (ms: number) => new Promise(done => setTimeout(done, ms))

const grade = (more: object) => ({
  overall: { score: 99, grade: 'A+' },
  dimensions: [{ name: 'quality', score: 99, grade: 'A+', reason: '' }],
  at: 1,
  notVerified: [],
  ...more,
})
const RUNNING = grade({ stale: true, running: true })
const DONE = grade({ stale: false })

const TICKS = {
  name: 'lane-ticks',
  register(on: On) {
    on('clock.every', async ($, e, next) => {
      if (e.ms === 15_000) await $.ui.log('lane timer asked')
      return next(e)
    })
  },
}

type Use = Parameters<typeof mock.clock>[0]
type Lane = { type: string; goal: string; startedAt: number; status: 'running' | 'completed'; id: string }

/** A copy that never got `session.start`: the stores hold what the old copy left. */
const stores = (on: Use, d: { lanes: Lane[]; grade: object }) => {
  const state: Record<string, unknown> = {
    lanes: { shape: 'lanes-1', value: d.lanes },
    grades: { shape: 'grades-1', value: { repos: [{ name: 'w', path: '/w' }], byPath: { '/w': d.grade }, running: null, tab: 'overview' } },
  }
  const asked: string[] = []
  const logs: string[] = []
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => {
    state[e.key] = (e as { value: unknown }).value
    return { value: { isSet: true, version: 2 } } as never
  })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('tests.json') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const isState = e.argv.includes('state')
    const isGrade = isState || e.argv.includes('grade')
    if (isGrade) asked.push(e.argv.join(' '))
    const last = d.grade as { running?: boolean }
    const stdout = isState ? JSON.stringify({ state: { grade: { grade: last, running: last.running === true, since: null, skip: null } } }) : isGrade ? JSON.stringify({ grade: last }) : ''
    return { value: { exitCode: isGrade ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { asked, logs }
}

const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}
const laneAt = (startedAt: number): Lane => ({ type: 'shark:code-writer', goal: 'fix', startedAt, status: 'running', id: 'a1' })
const ended = (l: Lane): Lane => ({ ...l, status: 'completed' })
const draws = (logs: string[]) => logs.filter(line => line === 'lane timer asked').length

describe('the lane timer after an options reload', () => {
  test('a reload with a running lane restarts the lane timer', OPTIONS, async ($, on) => {
    const clock = mock.clock(on)
    stores(on, { lanes: [laneAt(Date.now() - MINUTE_MS + TO_MINUTE_MS)], grade: DONE })
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: /0 min/ })).toBeDefined()
    await real(TO_MINUTE_MS + 100)
    await clock.advance(LANE_MS)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: /1 min/ })).toBeDefined()
    await ui.unmount()
  })

  test('one lane timer for each copy', { ...OPTIONS, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const { logs } = stores(on, { lanes: [laneAt(Date.now())], grade: DONE })
    for (let i = 0; i < 3; i += 1) {
      const ui = await $.ui.mount(PANE)
      await settle(clock)
      await ui.unmount()
    }
    expect(draws(logs)).toBe(1)
  })

  test('a reload with no running lane starts no lane timer', { ...OPTIONS, plugins: [TICKS] }, async ($, on) => {
    const clock = mock.clock(on)
    const { logs } = stores(on, { lanes: [ended(laneAt(Date.now()))], grade: DONE })
    const ui = await $.ui.mount(PANE)
    await settle(clock)
    await ui.unmount()
    expect(draws(logs)).toBe(0)
  })
})

describe('the grade follow after an options reload', () => {
  test('a reload during a running grade follows it again', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    const { asked } = stores(on, { lanes: [], grade: RUNNING })
    const ui = await $.ui.mount(PANE)
    await settle(clock)
    const first = asked.length
    expect(first).toBeGreaterThan(0)
    await clock.advance(FOLLOW_MS)
    await settle(clock)
    await ui.unmount()
    expect(asked.length).toBeGreaterThan(first)
  })

  test('a reload with no running grade starts no follow', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    const { asked } = stores(on, { lanes: [], grade: DONE })
    const ui = await $.ui.mount(PANE)
    await settle(clock)
    await clock.advance(FOLLOW_MS)
    await ui.unmount()
    expect(asked).toEqual([])
  })
})
