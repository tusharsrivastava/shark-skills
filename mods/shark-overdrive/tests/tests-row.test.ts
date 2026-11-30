import { describe, expect, test } from 'claude-code/testing'

import type { Grades, RepoGrade } from '../types'
import { healthModel, testsColour } from '../hooks/health-view'
import { AMBER, CORAL, GREEN, MUTED } from '../hooks/palette'
import { REVIEW_TIMEOUT_MS } from '../hooks/health'

// The Code health block shows the kit grade as it is (owner decision 2026-11-29): the kit records the test runs
// (hooks/test-results.mjs) and caps the grade itself; the pane draws the tests row from the grade's `tests`.

describe('healthModel with the kit cap', () => {
  // Owner decision 2026-11-29: the kit grade caps itself at C for a blocker (grade.mjs); the pane shows it as it is,
  // so the pane and the CLI read one source.
  const capped: RepoGrade = { overall: { score: 77, grade: 'C', cappedBy: ['1 rule break'] }, dimensions: [], at: 1, notVerified: [] }
  const grades: Grades = { repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': capped }, running: null, tab: '/w/app' }

  test('the kit cap and its cause show as the kit gives them', async () => {
    const m = healthModel(grades)
    expect([m.headline, m.cappedBy]).toEqual(['C', '1 rule break'])
  })

  test('failing tests are one more kit cause; the pane adds no cap of its own', async () => {
    const red: RepoGrade = { ...capped, overall: { score: 77, grade: 'C', cappedBy: ['1 rule break', '2 failing tests'] }, tests: { command: 'node --test', passed: 4, failed: 2, at: 1 } }
    const m = healthModel({ ...grades, byPath: { '/w/app': red } })
    expect([m.headline, m.cappedBy]).toEqual(['C', '1 rule break · 2 failing tests'])
    const clean: RepoGrade = { overall: { score: 99, grade: 'A+' }, dimensions: [], at: 1, notVerified: [] }
    expect(healthModel({ ...grades, byPath: { '/w/app': clean } }).headline).toBe('A+')
  })
})

describe('the review timeout', () => {
  // Seen 2026-11-29: the first session-scope review of a long session took minutes and was stopped at 60 s.
  test('the review timeout leaves room for the first review of a long session', async () => {
    expect(REVIEW_TIMEOUT_MS).toBe(300_000)
  })
})

describe('the tests row of a cut run (D-20261129-29e5)', () => {
  test('a cut run with a visible failure caps like any kit cause; the grade shows it', async () => {
    const red: RepoGrade = { overall: { score: 77, grade: 'C', cappedBy: ['failing tests (output cut)'] }, dimensions: [], at: 1, notVerified: [], tests: { command: 'npm test', passed: null, failed: null, cut: true, failing: true, at: 1 } }
    const grades: Grades = { repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': red }, running: null, tab: '/w/app' }
    expect([healthModel(grades).headline, healthModel(grades).cappedBy]).toEqual(['C', 'failing tests (output cut)'])
  })
})

describe('the tests row and the state of the code', () => {
  const run = { command: 'node --test', passed: 4, failed: 0, at: 1 }
  test('a run of older code is amber, never green (the kit state)', async () => {
    expect(testsColour({ ...run, state: 'green' })).toBe(GREEN)
    expect(testsColour({ ...run, state: 'stale' })).toBe(AMBER)
    expect(testsColour({ ...run, failed: 1, state: 'red' })).toBe(CORAL)
    expect(testsColour(null)).toBe(MUTED)
  })
})
