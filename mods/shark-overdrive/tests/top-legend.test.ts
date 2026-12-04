import { describe, expect, test } from 'claude-code/testing'

import { legendLine } from '../src/views/board/top'

// Live check 2026-12-05 (T-20261204-2246): under 48 columns the legend took 2 lines, and at 40 it cut "session".
const LEGEND = ['session', 'code health', 'project'].map(name => ({ name, colour: 'x' }))
const widthOf = (l: ReturnType<typeof legendLine>) =>
  l.items.reduce((n, i) => n + 2 + i.name.length, 0) + l.gap * (l.items.length - (l.hint ? 0 : 1)) + (l.hint ? '· ctrl+x tab'.length : 0)

describe('the legend line of the board header', () => {
  test('a wide pane shows each name and the hint, 2 columns apart', () => {
    const l = legendLine(LEGEND, false, 80)
    expect([l.items.map(i => i.name), l.hint, l.gap]).toEqual([['session', 'code health', 'project'], true, 2])
  })

  test('the hint goes first, then the gap gets smaller, then the names go', () => {
    expect([legendLine(LEGEND, false, 44).hint, legendLine(LEGEND, false, 44).gap]).toEqual([false, 2])
    expect(legendLine(LEGEND, false, 34).gap).toBe(1)
    expect(legendLine(LEGEND, false, 20).items.map(i => i.name)).toEqual(['', '', ''])
  })

  test('the line fits in one row at each width, and never cuts a name', () => {
    for (let columns = 6; columns <= 90; columns++) {
      const l = legendLine(LEGEND, false, columns)
      expect([columns, widthOf(l) <= columns]).toEqual([columns, true])
      expect(l.items.every(i => i.name === '' || LEGEND.some(x => x.name === i.name))).toBe(true)
    }
  })

  test('a focused pane has no hint', () => {
    expect(legendLine(LEGEND, true, 80).hint).toBe(false)
  })
})
