import { PANE, boardIsOpen, layoutNow, sectionsNow } from './options'
import { refreshBoard } from './refresh'
import { LAYOUT_COLUMNS } from '../../model/board'
import type { EngineInterface } from 'claude-code'
import { refreshAndFollow } from './health'

type Engine = EngineInterface
export async function openBoard($: Engine) {
  await refreshBoard($)
  if (sectionsNow().includes('health')) void refreshAndFollow($)
  // Transparent: the terminal's own background shows through, light or dark.
  const columns = LAYOUT_COLUMNS[layoutNow()]
  await $.ui.open({ id: PANE, title: 'shark', ...(columns !== undefined ? { columns } : {}), backgroundColor: 'transparent' })
}

// After a main turn, and at a start: refresh only while the board is open.
export async function refreshBoardIfOpen($: Engine) {
  try {
    if (await boardIsOpen($)) {
      await refreshBoard($)
      // The kit answers with its last grade, without a scan, so this is cheap.
      if (sectionsNow().includes('health')) void refreshAndFollow($)
    }
  } catch {
    // The next open refreshes it.
  }
}
