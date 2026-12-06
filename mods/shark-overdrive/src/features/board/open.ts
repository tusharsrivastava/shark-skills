import { PANE, boardIsOpen, layoutNow, sectionsNow } from './options'
import { refreshBoard } from './refresh'
import { LAYOUT_COLUMNS } from '../../model/board'
import type { EngineInterface as Engine } from 'claude-code'
import { refreshAndFollow } from './health'
import { resumeLaneTimer } from './lanes'
import { facts } from '../session-facts'
import { followsGrade } from '../../model/grades'
import type { Grades, Lane } from '../../../types'

const TERMINAL_BACKGROUND = 'transparent'

/** Refreshes the board and opens its pane. */
export async function openBoard($: Engine) {
  await refreshBoard($)
  if (sectionsNow().includes('health')) void refreshAndFollow($)
  const columns = LAYOUT_COLUMNS[layoutNow()]
  await $.ui.open({ id: PANE, title: 'shark', ...(columns !== undefined ? { columns } : {}), backgroundColor: TERMINAL_BACKGROUND })
}

/** Refreshes the board only while its pane is open. */
export async function refreshBoardIfOpen($: Engine) {
  try {
    if (await boardIsOpen($)) {
      await refreshBoard($)
      if (sectionsNow().includes('health')) void refreshAndFollow($)
    }
  } catch {
    return
  }
}

/**
 * Starts the work that an options reload stopped: the lane timer at each draw while none runs, and the grade follow at the first draw of this copy.
 *
 * @param lanes - The stored lanes.
 * @param grades - The stored grades.
 */
export function resumeOnDraw($: Engine, lanes: Lane[], grades: Grades) {
  resumeLaneTimer($, lanes)
  if (facts.isGradeFollowChecked) return
  facts.isGradeFollowChecked = true
  if (sectionsNow().includes('health') && followsGrade(grades, 0)) $.clock.after(0, () => void refreshAndFollow($))
}
