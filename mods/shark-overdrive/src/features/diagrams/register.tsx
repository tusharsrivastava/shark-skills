/**
 * Draws diagram fences in replies, in the terminal: ```mermaid (flowchart, gantt) and ```shark-zones.
 * A fence that it cannot read keeps the engine's own drawing. The stored message and /copy keep the source.
 */
import type { On } from 'claude-code'
import { iconSet, type Icons } from '../../ui/icons'
import { widthFor } from '../../ui/panel'
import { drawDiagram } from '../../views/diagrams'
import { diagramOf } from '../../model/diagrams'

let I: Icons = iconSet('nerd')
const widthOf = (columns: number | undefined) => widthFor(columns, 110, 4)

/** Registers the two renderers of diagram fences. `icons` is the `icons` setting. */
export const registerDiagrams = (on: On, icons: string) => {
  I = iconSet(icons)

  on('ui.render', { component: 'CodeBlock', props: { language: 'mermaid' } }, ($, e, next) => {
    if (!e.props.isClosed || e.props.language !== 'mermaid') return next(e)
    const diagram = diagramOf('mermaid', e.props.source)
    return diagram === null ? next(e) : drawDiagram($.ui.resolve(e), I, diagram, widthOf(e.viewport?.columns))
  })

  on('ui.render', { component: 'CodeBlock', props: { language: 'shark-zones' } }, ($, e, next) => {
    if (!e.props.isClosed || e.props.language !== 'shark-zones') return next(e)
    const diagram = diagramOf('shark-zones', e.props.source)
    return diagram === null ? next(e) : drawDiagram($.ui.resolve(e), I, diagram, widthOf(e.viewport?.columns))
  })
}
