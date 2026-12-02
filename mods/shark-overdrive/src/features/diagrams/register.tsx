import type { On } from 'claude-code'

import { iconSet, type Icons } from '../../ui/icons'
import type { El } from '../../ui/panel'
import { drawFlow, drawTimeline, drawZones } from '../../views/diagrams'
import { parseFlow } from '../../model/diagrams/flow'
import { parseGantt } from '../../model/diagrams/gantt'
import { parseZones } from '../../model/diagrams/zones'

// Draws diagram fences in replies, in the terminal: ```mermaid (flowchart,
// gantt) and ```shark-zones. Anything it cannot read keeps the engine's own
// drawing of the source, so a reply never shows a wrong picture. The stored
// message and /copy keep the source.

let I: Icons = iconSet('nerd')
const widthOf = (columns: number | undefined) => Math.max(40, Math.min(110, (columns ?? 100) - 4))

export const registerDiagrams = (on: On, icons: string) => {
  I = iconSet(icons)

  on('ui.render', { component: 'CodeBlock', props: { language: 'mermaid' } }, ($, e, next) => {
    if (!e.props.isClosed || e.props.language !== 'mermaid') return next(e)
    const el: El = $.ui.resolve(e)
    const width = widthOf(e.viewport?.columns)
    const flow = parseFlow(e.props.source)
    if (flow !== null) return drawFlow(el, I, flow, width)
    const timeline = parseGantt(e.props.source)
    if (timeline !== null) return drawTimeline(el, timeline, width)
    return next(e)
  })

  on('ui.render', { component: 'CodeBlock', props: { language: 'shark-zones' } }, ($, e, next) => {
    if (!e.props.isClosed || e.props.language !== 'shark-zones') return next(e)
    const zones = parseZones(e.props.source)
    return zones === null ? next(e) : drawZones($.ui.resolve(e), I, zones, widthOf(e.viewport?.columns))
  })
}
