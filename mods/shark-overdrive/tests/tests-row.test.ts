import { describe, expect, test } from 'claude-code/testing'

import type { Grades, RepoGrade } from '../types'
import { healthModel } from '../hooks/health-view'
import { REVIEW_TIMEOUT_MS } from '../hooks/health'
import { capGrade, testCounts } from '../hooks/test-counts'

// The tests row of the Code health block (owner, 2026-11-29): the pass and fail counts of the last test or gate
// command the session ran, read from its output; failing tests cap the grade the block shows at C.

describe('testCounts', () => {
  test('node --test: the ℹ lines, added up over the files of one command', async () => {
    expect(testCounts('ℹ tests 5\nℹ pass 5\nℹ fail 0\n')).toEqual({ passed: 5, failed: 0 })
    expect(testCounts('ℹ pass 37\nℹ fail 0\nℹ pass 19\nℹ fail 2\n')).toEqual({ passed: 56, failed: 2 })
  })

  test('pytest, vitest, jest', async () => {
    expect(testCounts('==== 3 failed, 120 passed, 2 skipped in 1.20s ====')).toEqual({ passed: 120, failed: 3 })
    expect(testCounts('======= 42 passed in 0.31s =======')).toEqual({ passed: 42, failed: 0 })
    expect(testCounts(' Test Files  1 failed | 9 passed (10)\n      Tests  2 failed | 118 passed (120)')).toEqual({ passed: 118, failed: 2 })
    expect(testCounts('Tests:       2 failed, 118 passed, 120 total')).toEqual({ passed: 118, failed: 2 })
  })

  test('bun and claude plugin test; go test -v', async () => {
    expect(testCounts(' 76 pass\n 0 fail\n')).toEqual({ passed: 76, failed: 0 })
    expect(testCounts('--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n--- PASS: TestC (0.00s)\nFAIL\n')).toEqual({ passed: 2, failed: 1 })
  })

  test('output with no counts: null', async () => {
    expect(testCounts('All checks passed!')).toBe(null)
    expect(testCounts('')).toBe(null)
  })
})

describe('capGrade', () => {
  test('a failing test caps the grade at C; a worse grade stays; no failure, no cap', async () => {
    expect(capGrade('A+', 3)).toBe('C')
    expect(capGrade('C+', 1)).toBe('C')
    expect(capGrade('D', 1)).toBe('D')
    expect(capGrade('A+', 0)).toBe('A+')
  })
})

describe('healthModel with the last test run', () => {
  const repo: RepoGrade = { overall: { score: 99, grade: 'A+' }, dimensions: [{ name: 'quality', grade: 'A+', score: 99, reason: '' }], at: 1, notVerified: [] }
  const grades: Grades = { repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': repo }, running: null, tab: 'overview' }

  test('failing tests cap the headline at C and say why', async () => {
    const m = healthModel(grades, { command: 'node --test', isOk: false, ms: 1, tests: { passed: 10, failed: 2 } })
    expect([m.headline, m.cappedBy]).toEqual(['C', '2 failing tests'])
  })

  test('passing tests, or no test run: the grade as the kit gives it', async () => {
    expect(healthModel(grades, { command: 'node --test', isOk: true, ms: 1, tests: { passed: 10, failed: 0 } }).headline).toBe('A+')
    expect(healthModel(grades, null).headline).toBe('A+')
    expect(healthModel(grades).cappedBy).toBe(null)
  })
})

describe('the review timeout', () => {
  // Seen 2026-11-29: the first session-scope review of a long session took minutes and was stopped at 60 s.
  test('the review timeout leaves room for the first review of a long session', async () => {
    expect(REVIEW_TIMEOUT_MS).toBe(300_000)
  })
})
