import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const OLD = 1_796_250_852_000
const ROOM = { timeoutMs: 20_000 }
const grade = (more: object) => ({ overall: { score: 95, grade: 'A' }, dimensions: [], at: OLD, notVerified: [], ...more })

const session = (on: On, answer: (argv: readonly string[]) => object) => {
  const state: Record<string, unknown> = {
    grades: { shape: 'grades-1', value: { repos: [{ name: 'w', path: '/w' }], byPath: { '/w': grade({ stale: false }) }, running: null, tab: 'overview' } },
  }
  const asked: string[] = []
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('.md') && !e.path.endsWith('tests.json') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('ui.log', () => ({ value: undefined }))
  on('turn.complete', () => ({ text: '' }))
  on('process.run', (_, e) => {
    const isGrade = e.argv.includes('grade')
    if (isGrade) asked.push(e.argv.slice(2).join(' '))
    const last = e.argv.includes('state') ? (answer(e.argv) as { running?: boolean }) : null
    const stdout = last ? JSON.stringify({ state: { grade: { grade: last, running: last.running === true, since: null, skip: null } } }) : isGrade ? JSON.stringify({ grade: answer(e.argv) }) : e.argv.includes('paths') ? '{"paths":{"reviewHook":"/kit/hooks/review.mjs","testsFile":"/w/tests.json"}}' : '{}'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { state, asked }
}
const shown = (state: Record<string, unknown>) => (state.grades as { value: { byPath: Record<string, { stale?: boolean; at: number }> } }).value.byPath['/w']!
const turnEnd = ($: { turn: { complete: (e: never) => Promise<unknown> } }) =>
  $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)

describe('the grade on the board after a commit (zone Z3)', () => {
  test('a turn end with a stale grade and no kit run gives a grade of the current state without the rescan key', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    const { state } = session(on, argv => (argv.includes('state') ? grade({ stale: true }) : grade({ stale: false, at: OLD + 8 * 3_600_000 })))
    await turnEnd($)
    for (let i = 0; i < 70; i += 1) await clock.advance(5_000)
    expect(shown(state).stale).toBe(false)
  })

  test('a turn end with a grade of the current state asks the kit for no new grade', async ($, on) => {
    const clock = mock.clock(on)
    const { asked } = session(on, () => grade({ stale: false }))
    await turnEnd($)
    for (let i = 0; i < 20; i += 1) await clock.advance(5_000)
        expect(asked).toEqual([])
  })

  test('a turn end while the kit grades follows the run to the new grade', async ($, on) => {
    const clock = mock.clock(on)
    let now: object = grade({ stale: true, running: true })
    const { state } = session(on, () => now)
    await turnEnd($)
    for (let i = 0; i < 5; i += 1) await clock.advance(10)
    now = grade({ stale: false, at: OLD + 1 })
    await clock.advance(5_000)
    for (let i = 0; i < 5; i += 1) await clock.advance(10)
    expect(shown(state)).toMatchObject({ stale: false, at: OLD + 1 })
  })

  test('H11: a grade that runs for 6 minutes is followed to its end, not dropped after 60 reads of 5 s', ROOM, async ($, on) => {
    const clock = mock.clock(on)
    let now: object = grade({ stale: true, running: true })
    const { state } = session(on, () => now)
    await turnEnd($)
    for (let i = 0; i < 72; i += 1) await clock.advance(5_000)
    now = grade({ stale: false, at: OLD + 1 })
    for (let i = 0; i < 3; i += 1) await clock.advance(5_000)
    expect(shown(state)).toMatchObject({ stale: false, at: OLD + 1 })
  })
})
