import { describe, expect, test } from 'claude-code/testing'

import type { Grades, RepoGrade } from '../types'
import { AMBER } from '../hooks/palette'
import { EMPTY_HEALTH } from '../hooks/health'
import { barCellsFor, fixIssueLine, healthModel, issueRows, LABEL_W, notPerformedLine, spareRows } from '../hooks/health-view'

const dim = (name: string, grade: string | null, score: number | null, missing = false) => ({ name, grade, score, reason: '', ...(missing ? { missing } : {}) })
const graded = (overall: string | null, dims = [dim('quality', 'C', 75), dim('architecture', null, null, true), dim('security', 'C', 75), dim('known issues', 'A-', 90)]): RepoGrade => ({
  overall: overall === null ? null : { score: 79, grade: overall },
  dimensions: dims,
  at: 1,
  notVerified: [],
})
const grades = (byPath: Grades['byPath'], repos = [{ name: 'app', path: '/w/app' }], tab = 'overview'): Grades => ({ repos, byPath, running: null, tab })

describe('healthModel', () => {
  test('one repository with grades: its overall grade is the headline', async () => {
    const m = healthModel(grades({ '/w/app': graded('C+') }))
    expect([m.isMulti, m.tab, m.headline, m.notSetUp, m.hasGrades, m.isRootTab]).toEqual([false, '/w/app', 'C+', false, true, true])
  })

  test('no quality, architecture or security data: not set up, whatever known issues say', async () => {
    const none = graded(null, [dim('quality', null, null, true), dim('architecture', null, null, true), dim('security', null, null, true), dim('known issues', 'A', 95)])
    expect(healthModel(grades({ '/w/app': none })).notSetUp).toBe(true)
  })

  test('analyzers that failed are not "not set up" (seen 2026-11-30)', async () => {
    const failed = { ...graded(null, [dim('quality', null, null, true), dim('architecture', null, null, true), dim('security', null, null, true), dim('known issues', 'A', 95)]), notVerified: ['`opengrep` not installed'] }
    expect(healthModel(grades({ '/w/app': failed })).notSetUp).toBe(false)
  })

  test('before the first answer: not graded, not "not set up"', async () => {
    const m = healthModel(grades({}))
    expect([m.headline, m.notSetUp, m.hasGrades]).toEqual(['not graded', false, false])
  })

  test('a workspace on the overview tab: each overall grade, side by side', async () => {
    const repos = [{ name: 'api', path: '/w/api' }, { name: 'web', path: '/w/web' }]
    const m = healthModel(grades({ '/w/api': graded('A-'), '/w/web': graded('B') }, repos, 'overview'))
    expect([m.isMulti, m.isOverview, m.headline, m.isRootTab]).toEqual([true, true, 'A- / B', false])
  })
})

describe('dimension row widths', () => {
  // icon 2 + label + bar + " 100%" 5 + "  A+" 4: the row fills the panel's inner width, with a space after the longest label.
  test('the bar takes the rest of the width, so no space stays on the right', async () => {
    expect(LABEL_W).toBe('architecture'.length + 1)
    for (const width of [40, 64, 90]) expect(2 + LABEL_W + barCellsFor(width) + 5 + 4).toBe(width)
  })

  test('a narrow panel keeps a bar of 8 cells', async () => {
    expect(barCellsFor(20)).toBe(8)
  })
})

// Decision D-20261130-e1c0: the kit caps the grade at C for a check that was not performed; the pane names the check,
// why it did not run, and the rescan key.
describe('checks that were not performed', () => {
  const base = graded('C', [dim('quality', 'A+', 99), { ...dim('architecture', null, null, true), reason: 'add the arch:check row' }, dim('security', 'A+', 100), dim('known issues', 'A+', 100)])

  test('each is named with its reason, and the rescan key', async () => {
    const g = { ...base, overall: { score: 76, grade: 'C', cappedBy: ['check not performed: architecture'], notPerformed: ['architecture'] } }
    expect(notPerformedLine(g)).toBe('check not performed: architecture (add the arch:check row). h: rescan')
  })

  test('a complete scan has no such line', async () => {
    expect(notPerformedLine({ ...base, overall: { score: 99, grade: 'A+' } })).toBe(null)
  })
})

describe('a stale grade (D-20261130-6de7)', () => {
  test('keeps the grade, says stale, in the warning colour', async () => {
    const fresh = healthModel(grades({ '/w/app': graded('A+') }))
    const stale = healthModel(grades({ '/w/app': { ...graded('A+'), stale: true } }))
    expect(stale.headline).toBe('A+ · stale')
    expect(stale.colour).toBe(AMBER)
    expect(fresh.colour === AMBER).toBe(false)
    expect(healthModel(grades({ '/w/app': { ...graded('A+'), stale: false } })).headline).toBe('A+')
  })
})

// Owner request 2026-11-30: C with three dimensions at 100 showed no reason, and half of the block was empty.
describe('the reason of a limited grade', () => {
  const at = (overall: RepoGrade['overall']) => healthModel(grades({ '/w/app': { ...graded('C'), overall } })).cappedBy
  // Seen 2026-11-30 at 54 columns: the keys cut the "C-" off. The row of the dimension shows its grade, so the header has the name only.
  test('the limiting dimension shows after the blockers, by its name', async () => {
    const dims = [dim('quality', 'A+', 99), dim('known issues', 'C-', 70)]
    const at = (overall: RepoGrade['overall']) => healthModel(grades({ '/w/app': { ...graded('C', dims), overall } })).cappedBy
    expect(at({ score: 76, grade: 'C', limitedBy: ['known issues C-'] })).toBe('known issues')
    expect(at({ score: 76, grade: 'C', cappedBy: ['1 failing test'], limitedBy: ['known issues C-'] })).toBe('1 failing test · known issues')
    const text = `x CODE HEALTH  C · ${at({ score: 76, grade: 'C', limitedBy: ['known issues C-'] })} d: details h: rescan`
    expect(text.length <= 54).toBe(true)
  })
  test('text that names no dimension shows as the kit gives it; no limit shows nothing', async () => {
    expect(at({ score: 76, grade: 'C', limitedBy: ['something else'] })).toBe('something else')
    expect(at({ score: 100, grade: 'A+' })).toBe(null)
  })
})

describe('the open issues in the empty rows', () => {
  const m = healthModel(grades({ '/w/app': graded('C', [dim('quality', 'A+', 99), dim('architecture', 'A+', 100), dim('security', 'A+', 100), dim('known issues', 'C-', 70)]) }))
  test('the rows that the block has left: frame, header, rule, footer, four dimensions, tests and the live line are taken', async () => {
    expect(spareRows(m, EMPTY_HEALTH, 60, 20)).toBe(20 - 6 - 6)
    expect(spareRows(m, EMPTY_HEALTH, 60, 12)).toBe(0)
    expect(spareRows(m, EMPTY_HEALTH, 60, 9)).toBe(0)
    expect(spareRows(m, EMPTY_HEALTH, 60, undefined)).toBe(0)
  })
  test('up to three new findings take rows first', async () => {
    const f = { ruleId: 'r', level: 'warning' as const, file: 'a.ts', line: 1, message: 'm' }
    expect(spareRows(m, { ...EMPTY_HEALTH, status: 'findings', findings: [f, f, f, f] }, 60, 20)).toBe(5)
  })
  test('a warning that wraps takes each of its rows', async () => {
    const long = healthModel(grades({ '/w/app': { ...graded('C'), notVerified: ['x'.repeat(100)] } }))
    expect(spareRows(long, EMPTY_HEALTH, 60, 20)).toBeLessThan(7)
  })
  test('all items when they fit; else the last row says how many more', async () => {
    expect(issueRows(['a', 'b'], 4)).toEqual({ shown: ['a', 'b'], more: 0 })
    expect(issueRows(['a', 'b', 'c'], 4)).toEqual({ shown: ['a', 'b', 'c'], more: 0 })
    expect(issueRows(['a', 'b', 'c', 'd'], 4)).toEqual({ shown: ['a', 'b'], more: 2 })
    expect(issueRows(['a', 'b', 'c'], 2)).toEqual({ shown: [], more: 0 })
    expect(issueRows(['a'], 2)).toEqual({ shown: ['a'], more: 0 })
    expect(issueRows([], 9)).toEqual({ shown: [], more: 0 })
  })
  test('a click adds a fix line that names the file', async () => {
    expect(fixIssueLine('A slow scan', 'HANDOFF.md')).toBe('Fix this known issue (HANDOFF.md, Queue): A slow scan')
  })
})
