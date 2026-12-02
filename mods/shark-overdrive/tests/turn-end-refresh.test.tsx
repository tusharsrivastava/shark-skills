import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const STALE = { shape: 'health-1', value: { status: 'stale', findings: [], notVerified: [], files: 169, stale: 169, at: 1, tree: 'old', scope: 'session', base: 'abc1234' } }

const REVIEW_STALE = '{"status":"stale","findings":[],"notVerified":[],"files":[],"review":{"stale":["a.ts"]}}'
const REVIEW_CLEAN = '{"status":"clean","findings":[],"notVerified":[],"files":[],"review":{"stale":[]}}'
const ANSWERS: [(line: string) => boolean, string][] = [
  [line => line.includes(' paths '), '{"paths":{"reviewHook":"/kit/hooks/review.mjs","testsFile":"/w/tests.json"}}'],
  [line => line.includes(' base'), 'abc1234\n'],
  [line => line.includes(' operator '), '{"operator":{"on":true}}'],
  [line => line.startsWith('git branch'), 'next\n'],
  [line => line.startsWith('git status'), ''],
]

const session = (on: On, gate?: { review: Promise<void> }) => {
  const state: Record<string, unknown> = { health: STALE }
  const reviews: string[] = []
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('.md') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('ui.log', () => ({ value: undefined }))
  on('turn.complete', () => ({ text: '' }))
  const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  const review = (line: string) => {
    reviews.push(line)
    const held = gate !== undefined && reviews.length === 1
    const answer = held ? REVIEW_STALE : REVIEW_CLEAN
    return held ? gate.review.then(() => out(answer)) : out(answer)
  }
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    if (line.includes(' review ')) return review(line)
    return out(ANSWERS.find(([matches]) => matches(line))?.[1] ?? '{}')
  })
  return { state, reviews }
}

const health = (state: Record<string, unknown>) => (state.health as { value: { status: string; at: number } }).value

describe('the Health block at the end of a main turn', () => {
  test('a main turn that ends with the board open asks the review again and stores its answer', async ($, on) => {
    const clock = mock.clock(on)
    const { state, reviews } = session(on)
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    for (let i = 0; i < 5; i += 1) await clock.advance(10)
    expect(reviews.length).toBe(1)
    expect(health(state).status).toBe('clean')
  })

  test('a main turn that ends while the review of an earlier turn still runs gets a review of its own', async ($, on) => {
    const clock = mock.clock(on)
    let release = () => {}
    const gate = { review: new Promise<void>(resolve => { release = resolve }) }
    const { state, reviews } = session(on, gate)
    await $.turn.complete({ answer: 'first', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    for (let i = 0; i < 5; i += 1) await clock.advance(10)
    expect(reviews.length).toBe(1)
    await $.turn.complete({ answer: 'second', durationMs: 1000, isAborted: false, turnId: 't2', reason: 'answer' } as never)
    release()
    for (let i = 0; i < 10; i += 1) await clock.advance(10)
    expect(reviews.length).toBe(2)
    expect(health(state).status).toBe('clean')
  })
})
