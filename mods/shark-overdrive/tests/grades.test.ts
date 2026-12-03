import { describe, expect, test } from 'claude-code/testing'

import { asksForGrade, followsGrade, gradeTone, rootRepos, scoreBar } from '../src/model/grades'

describe('rootRepos (the kit gives gradeRepos, D-20261130-05b1)', () => {
  test('the session root is the one repository when the kit gives no project facts', async () => {
    expect(rootRepos('/w/app')).toEqual([{ name: 'app', path: '/w/app' }])
  })
})

describe('scoreBar', () => {
  test('a heavy line for the score and a dotted track for the rest, together the cells', async () => {
    expect(scoreBar(100, 8)).toEqual({ fill: '━━━━━━━━', track: '' })
    expect(scoreBar(50, 8)).toEqual({ fill: '━━━━', track: '····' })
    expect(scoreBar(75, 10)).toEqual({ fill: '━━━━━━━━', track: '··' })
    expect(scoreBar(0, 4)).toEqual({ fill: '', track: '····' })
  })

  test('no score: the whole track', async () => {
    expect(scoreBar(null, 4)).toEqual({ fill: '', track: '····' })
  })
})

describe('gradeTone', () => {
  test('A teal, B green, C amber, D and F coral, none muted', async () => {
    expect(['A+', 'A-', 'B', 'C+', 'D', 'F', null].map(gradeTone)).toEqual(['accent', 'accent', 'green', 'amber', 'coral', 'coral', 'muted'])
  })
})

// D-20261130-ec07: the kit grades in the background at the end of a turn; the pane reads the last grade until it is new.
describe('followsGrade', () => {
  const at = (grade: object) => ({ repos: [{ name: 'app', path: '/w/app' }], byPath: { '/w/app': { overall: null, dimensions: [], at: 1, notVerified: [], ...grade } }, running: null, tab: 'overview' })

  test('reads again while the kit grades, and the first times while the run can still start', async () => {
    expect(followsGrade(at({ stale: true, running: true }), 30)).toBe(true)
    expect([0, 1, 2].map(n => followsGrade(at({ stale: true }), n))).toEqual([true, true, false])
  })
  test('stops on a new grade and without a grade', async () => {
    expect(followsGrade(at({ stale: false }), 0)).toBe(false)
    expect(followsGrade({ ...at({}), byPath: {} }, 0)).toBe(false)
    expect(followsGrade({ ...at({}), byPath: { '/w/app': { error: 'x', at: 1 } } }, 0)).toBe(false)
  })
  test('H11: a grade that runs longer than 5 minutes (60 reads of 5 s) is still followed', async () => {
    expect(followsGrade(at({ stale: true, running: true }), 61)).toBe(true)
    expect(followsGrade(at({ stale: true, running: true }), 500)).toBe(true)
  })
  test('the pane asks once for a grade when it is stale, no grade runs, and the kit did not start one', async () => {
    expect(asksForGrade(at({ stale: true }), 2)).toEqual(['/w/app'])
    expect(asksForGrade(at({ stale: true }), 1)).toEqual([])
    expect(asksForGrade(at({ stale: true }), 3)).toEqual([])
    expect(asksForGrade(at({ stale: true, running: true }), 2)).toEqual([])
    expect(asksForGrade(at({ stale: true, skip: 'off' }), 2)).toEqual([])
    expect(asksForGrade(at({ stale: false }), 2)).toEqual([])
  })
})
