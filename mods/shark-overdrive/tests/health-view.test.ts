import { describe, expect, test } from 'claude-code/testing'

import type { Grades, RepoGrade } from '../types'
import { barCellsFor, healthModel, LABEL_W } from '../hooks/health-view'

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
