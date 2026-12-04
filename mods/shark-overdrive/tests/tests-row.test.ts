import { describe, expect, test } from 'claude-code/testing'

import type { Grades, RepoGrade, TestRun } from '../types'
import { barCellsFor, healthModel, repoBody, testsColour, testsMark, testsRow } from '../src/views/board/health'
import { iconSet } from '../src/ui/icons'
import { gateMark } from '../src/views/board/session'
import { AMBER, CORAL, GREEN, MUTED } from '../src/ui/palette'
import { REVIEW_TIMEOUT_MS } from '../src/model/health'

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
    const red: RepoGrade = { ...capped, overall: { score: 77, grade: 'C', cappedBy: ['1 rule break', '2 failing tests'] }, tests: { command: 'node --test', passed: 4, failed: 2, at: 1, state: 'red', verdict: 'red' } }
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
    const red: RepoGrade = { overall: { score: 77, grade: 'C', cappedBy: ['failing tests (output cut)'] }, dimensions: [], at: 1, notVerified: [], tests: { command: 'npm test', passed: null, failed: null, cut: true, failing: true, at: 1, state: 'red', verdict: 'red' } }
    const grades: Grades = { repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': red }, running: null, tab: '/w/app' }
    expect([healthModel(grades).headline, healthModel(grades).cappedBy]).toEqual(['C', 'failing tests (output cut)'])
  })
})

describe('the tests row and the state of the code', () => {
  const run = { command: 'node --test', passed: 4, failed: 0, at: 1 }
  test('a run of older code is amber, never green (the kit state)', async () => {
    expect(testsColour({ ...run, state: 'green', verdict: 'green' })).toBe(GREEN)
    expect(testsColour({ ...run, state: 'stale', verdict: 'old' })).toBe(AMBER)
    expect(testsColour({ ...run, failed: 1, state: 'red', verdict: 'red' })).toBe(CORAL)
    expect(testsColour(null)).toBe(MUTED)
  })

  // D-20261201-dfbb; the look is the owner's answer of 2026-12-01 to D3.1.
  const texts = (t: TestRun | null) => [...JSON.stringify(testsRow({ Text: 'Text' } as never, iconSet('plain'), t, 8)).matchAll(/"children":\["([^"]*)"\]/g)].map(x => x[1])
  test('M4: the tests row of a partial green run has a half mark and the word', async () => {
    expect(texts({ ...run, state: 'green', coverage: 'partial', verdict: 'partial' }).slice(-2)).toEqual([' 100%', '  ◐ part'])
    expect(texts({ ...run, state: 'green', coverage: 'whole', verdict: 'green' })).toEqual(texts({ ...run, state: 'green', verdict: 'green' }))
    expect(texts({ ...run, state: 'green', verdict: 'green' }).at(-1)).toBe('  ✓')
    for (const t of [{ ...run, state: 'stale' as const, verdict: 'old' as const }, { ...run, failed: 1, state: 'red' as const, verdict: 'red' as const }]) expect(texts({ ...t, coverage: 'partial' })).toEqual(texts(t))
  })
  // Seen 2026-12-01: the row was wider than the panel, so the word was cut to `◐…`.
  test('M4: each mark fits the width of the row', async () => {
    for (const width of [46, 60, 96])
      for (const icons of ['plain', 'nerd'] as const)
        for (const t of [{ ...run, state: 'green' as const, coverage: 'partial' as const, verdict: 'partial' as const }, { ...run, state: 'green' as const, verdict: 'green' as const }, { ...run, state: 'stale' as const, verdict: 'old' as const }, null]) {
          const row = [...JSON.stringify(testsRow({ Text: 'Text' } as never, iconSet(icons), t, barCellsFor(width))).matchAll(/"children":\["([^"]*)"\]/g)].map(x => x[1]).join('')
          expect([width, icons, [...row].length <= width]).toEqual([width, icons, true])
        }
  })
  // Owner request 2026-12-01: while the tests row says `part`, every bar has the same cell count, so the percents line up.
  test('M4: the bars of the block have one width while the tests row says part', async () => {
    const dimension = (name: string, score: number) => ({ name, score, grade: 'A', reason: '' })
    const repo = (tests: TestRun): RepoGrade => ({
      overall: { score: 90, grade: 'A' },
      dimensions: [dimension('quality', 99), dimension('architecture', 100), dimension('security', 100), dimension('known issues', 70)],
      at: 1,
      notVerified: [],
      tests,
    })
    const percentColumns = (tests: TestRun, width: number) => {
      const grades: Grades = { repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': repo(tests) }, running: null, tab: '/w/app' }
      const rows = repoBody({ Text: 'Text' } as never, iconSet('plain'), healthModel(grades), grades, barCellsFor(width)) as unknown[]
      return rows.filter(Boolean).map(r => [...[...JSON.stringify(r).matchAll(/"children":\["([^"]*)"\]/g)].map(x => x[1]).join('')].indexOf('%'))
    }
    for (const width of [46, 60])
      for (const coverage of ['partial', 'whole'] as const) {
        const columns = percentColumns({ ...run, state: 'green', coverage, verdict: coverage === 'partial' ? 'partial' : 'green' }, width)
        expect([width, coverage, new Set(columns).size, columns.length]).toEqual([width, coverage, 1, 5])
      }
  })
  test('M5: a partial run is amber only when the state is green', async () => {
    const colour = (t: TestRun) => testsColour({ ...t, coverage: 'partial' })
    expect([colour({ ...run, state: 'green', verdict: 'partial' }), colour({ ...run, state: 'stale', verdict: 'old' }), colour({ ...run, failed: 1, state: 'red', verdict: 'red' })]).toEqual([AMBER, AMBER, CORAL])
    expect(testsColour({ ...run, state: 'green', coverage: 'whole', verdict: 'green' })).toBe(GREEN)
  })
})

describe('the gate row and the tests row draw one test answer (D-20261203-da20)', () => {
  const base = { command: 'node --test', passed: 4, failed: 0, at: 1 }
  const answers: TestRun[] = [
    { ...base, state: 'green', verdict: 'green' },
    { ...base, state: 'green', coverage: 'partial', verdict: 'partial' },
    { ...base, failed: 1, state: 'red', verdict: 'red' },
    { ...base, state: 'stale', verdict: 'old' },
  ]
  test('each answer has the same mark in both rows', async () => {
    const I = iconSet('plain')
    for (const run of answers) expect(testsMark(run, I).startsWith(String(gateMark(run, I)))).toBe(true)
  })
})
