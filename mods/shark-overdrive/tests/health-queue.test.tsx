import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import { REVIEW_TIMEOUT_MS, STUCK_MARGIN_MS } from '../src/model/health'

// Seen 2026-12-02: a refresh that came during a running review was dropped, and the CODE HEALTH block kept the old answer.
const STALE = { shape: 'health-1', value: { status: 'stale', findings: [], notVerified: [], files: 1, stale: 1, at: 1, tree: 'old', scope: 'session', base: 'abc1234' } }
const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const

/** A session whose first review waits for `release`; `reviews` holds the command line of each review. */
const session = (on: On) => {
  const state: Record<string, unknown> = { health: STALE }
  const reviews: string[] = []
  const logs: string[] = []
  let release = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('.md') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('ui.log', (_, e) => { logs.push(`${e.to}: ${e.text}`); return { value: undefined } })
  on('turn.complete', () => ({ text: '' }))
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (line.includes(' paths ')) return out('{"paths":{"reviewHook":"/kit/hooks/review.mjs","testsFile":"/w/tests.json"}}')
    if (line.includes(' base')) return out('abc1234\n')
    if (line.includes(' state --json --scope') || line.includes(' review ')) {
      reviews.push(line)
      const answer = out(line.includes(' state --json --scope') ? '{"state":{"review":{"status":"clean","findings":[],"files":0,"stale":[]}}}' : '{"status":"clean","findings":[],"notVerified":[],"files":[],"review":{"stale":[]}}')
      return reviews.length === 1 ? gate.then(() => answer) : answer
    }
    if (line.includes(' operator ')) return out('{"operator":{"on":true}}')
    if (line.startsWith('git branch')) return out('next\n')
    return out('{}')
  })
  return { state, reviews, logs, release: () => release() }
}

const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 10; i += 1) await clock.advance(10)
}
const turn = (id: string) => ({ answer: id, durationMs: 1000, isAborted: false, turnId: id, reason: 'answer' }) as never

describe('a review asked for while one runs', () => {
  test('three calls during one run make exactly one more run', async ($, on) => {
    const clock = mock.clock(on)
    const { reviews, release } = session(on)
    await $.turn.complete(turn('t1'))
    await settle(clock)
    expect(reviews.length).toBe(1)
    for (const id of ['t2', 't3', 't4']) await $.turn.complete(turn(id))
    await settle(clock)
    expect(reviews.length).toBe(1)
    release()
    await settle(clock)
    expect(reviews.length).toBe(2)
    await settle(clock)
    expect(reviews.length).toBe(2)
  })

  test('a rescan queued behind a status refresh still runs as a rescan', async ($, on) => {
    const clock = mock.clock(on)
    const { reviews, state, release } = session(on)
    const ui = await $.ui.mount(PANE)
    await $.turn.complete(turn('t1'))
    await settle(clock)
    expect(reviews.length).toBe(1)
    await ui.press({ key: 'rescan' })
    await $.turn.complete(turn('t2'))
    release()
    await settle(clock)
    await ui.unmount()
    expect(reviews.length).toBe(2)
    expect(reviews[0]).toContain(' state ')
    expect(reviews[1]).not.toContain(' state ')
    expect((state.health as { value: { status: string } }).value.status).toBe('clean')
  })
})

describe('a review whose process never ends', () => {
  test('blocks a new run only until the review timeout plus the margin has passed, then logs one debug line', async ($, on) => {
    const clock = mock.clock(on)
    const { reviews, logs } = session(on) // the first review is never released
    await $.turn.complete(turn('t1'))
    await settle(clock)
    expect(reviews.length).toBe(1)
    await clock.advance(REVIEW_TIMEOUT_MS + STUCK_MARGIN_MS - 1_000)
    await $.turn.complete(turn('t2'))
    await settle(clock)
    expect(reviews.length).toBe(1)
    expect(logs.filter(l => l.includes('never ended'))).toEqual([])
    await clock.advance(2_000)
    await $.turn.complete(turn('t3'))
    await settle(clock)
    expect(reviews.length).toBe(2)
    expect(logs.filter(l => l.includes('never ended')).length).toBe(1)
    expect(logs.find(l => l.includes('never ended'))).toMatch(/^debug: shark-overdrive: /)
  })
})
