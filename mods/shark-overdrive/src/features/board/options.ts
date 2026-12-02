import { DEFAULT_SECTIONS, type Layout, type Section } from '../../model/board'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface
export const PANE = 'shark-board'

let layout: Layout = 'auto'
let sections: Section[] = DEFAULT_SECTIONS

/** Sets the layout and the section order that the user chose. */
export function setBoardOptions(chosen: Layout, order: Section[]) {
  layout = chosen
  sections = order
}
export const layoutNow = () => layout
export const sectionsNow = () => sections

/** Says if the board pane is open. */
export async function boardIsOpen($: Engine) {
  return (await $.ui.panes()).some(p => p.id === PANE)
}
