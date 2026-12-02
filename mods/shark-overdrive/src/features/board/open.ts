import { PANE, boardIsOpen, layoutNow, sectionsNow } from './options'
import { refreshBoard } from './refresh'
import { LAYOUT_COLUMNS } from '../../model/board'
import type { EngineInterface } from 'claude-code'
import { refreshAndFollow } from './health'

type Engine = EngineInterface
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
