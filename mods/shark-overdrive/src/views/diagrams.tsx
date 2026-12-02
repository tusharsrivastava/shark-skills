/** Our own drawings of diagram fences in replies (terminal): a flowchart as layered boxes, a timeline as bars on one axis, the zone board as a table. */
import type { RenderChildren, RenderElement } from 'claude-code'
import { fit } from '../model/format'
import type { Icons } from '../ui/icons'
import { ACCENT, AMBER, CORAL, GREEN, MUTED, SEPARATOR, STEEL, VIOLET } from '../ui/palette'
import { readableOn } from '../ui/colour'
import { type El, table } from '../ui/panel'
import { type Flow, type FlowNode, type FlowStyle, layersOf } from '../model/diagrams/flow'
import { type Timeline, barOf } from '../model/diagrams/gantt'
import type { Diagram } from '../model/diagrams'
import type { ZoneCell, Zones } from '../model/diagrams/zones'


const HUES = [ACCENT, VIOLET, GREEN, AMBER, STEEL]
const BORDER: Record<FlowNode['shape'], string> = { box: 'single', round: 'round', circle: 'round', diamond: 'double', flag: 'single' }

export type NodeLook = { border: string; background?: string; text: string }

/** The colours of one node: its Mermaid style, or the colour of its layer when it has none. */
export function lookOf(style: FlowStyle, hue: string): NodeLook {
  const border = style.stroke ?? style.fill ?? hue
  if (style.fill === undefined) return { border, text: style.color ?? border }
  return { border, background: style.fill, text: style.color ?? readableOn(style.fill) }
}

function nodeBox(el: El, n: FlowNode, look: NodeLook, maxLabel: number): RenderChildren {
  const { Box, Text } = el
  const fill = look.background === undefined ? {} : { backgroundColor: look.background }
  return (
    <Box key={`n-${n.id}`} borderStyle={BORDER[n.shape]} borderColor={look.border} paddingX={1} flexShrink={0} {...fill}>
      <Text color={look.text} {...fill} wrap="truncate-end">{fit(n.label, maxLabel)}</Text>
    </Box>
  )
}

/** The arrow row between two layers, with the labels of the edges that cross it. */
function arrowRow(el: El, flow: Flow, from: FlowNode[], to: FlowNode[], key: string): RenderChildren {
  const { Box, Text } = el
  const upper = new Set(from.map(n => n.id))
  const lower = new Set(to.map(n => n.id))
  const labels = [...new Set(flow.edges.filter(e => upper.has(e.from) && lower.has(e.to) && e.label !== '').map(e => e.label))]
  return (
    <Box key={key} flexDirection="row" justifyContent="center">
      <Text color={MUTED}>▼</Text>
      {labels.length > 0 ? <Text dimColor>{` ${labels.join(' · ')}`}</Text> : null}
    </Box>
  )
}

/** Edges the layers do not show: they skip a layer or go back up (a retry, a loop). */
function otherEdges(el: El, I: Icons, flow: Flow, layers: FlowNode[][]): RenderChildren {
  const { Text } = el
  const layerOf = new Map<string, number>()
  layers.forEach((l, i) => l.forEach(n => layerOf.set(n.id, i)))
  const label = (id: string) => flow.nodes.find(n => n.id === id)?.label ?? id
  const extra = flow.edges.filter(e => (layerOf.get(e.to) ?? 0) - (layerOf.get(e.from) ?? 0) !== 1)
  return extra.map((e, i) => (
    <Text key={`x-${i}`} dimColor wrap="truncate-end">
      {`${I.next} ${label(e.from)} → ${label(e.to)}${e.label !== '' ? `  (${e.label})` : ''}`}
    </Text>
  ))
}

/** Draws a flowchart as layered boxes, `width` columns wide. */
function drawFlow(el: El, I: Icons, flow: Flow, width: number): RenderElement {
  const { Box } = el
  const layers = layersOf(flow)
  const maxLabel = Math.max(8, Math.floor(width / Math.max(1, ...layers.map(l => l.length))) - 6)
  const rows: RenderChildren[] = []
  layers.forEach((layer, i) => {
    if (i > 0) rows.push(arrowRow(el, flow, layers[i - 1] ?? [], layer, `a-${i}`))
    const colour = HUES[i % HUES.length] ?? ACCENT
    rows.push(
      <Box key={`l-${i}`} flexDirection="row" justifyContent="center" gap={2}>
        {layer.map(n => nodeBox(el, n, lookOf(flow.styles[n.id] ?? {}, colour), maxLabel))}
      </Box>,
    )
  })
  return (
    <Box flexDirection="column" marginY={1}>
      {rows}
      {otherEdges(el, I, flow, layers)}
    </Box>
  )
}

const short = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

function axisRow(el: El, tl: Timeline, labelW: number, cells: number): RenderChildren {
  const { Text } = el
  const left = short(tl.min)
  const right = `${short(tl.max)}${tl.unit}`
  const mid = short((tl.min + tl.max) / 2)
  const gapA = Math.max(1, Math.floor(cells / 2) - left.length - Math.floor(mid.length / 2))
  const gapB = Math.max(1, cells - left.length - gapA - mid.length - right.length)
  return [
    <Text key="axis" color={SEPARATOR}>{`${' '.repeat(labelW)}└${'─'.repeat(cells)}`}</Text>,
    <Text key="ticks" dimColor>{`${' '.repeat(labelW + 1)}${left}${' '.repeat(gapA)}${mid}${' '.repeat(gapB)}${right}`}</Text>,
  ]
}

/** Draws a timeline as bars on one axis, `width` columns wide. */
function drawTimeline(el: El, tl: Timeline, width: number): RenderElement {
  const { Box, Text } = el
  const labelW = Math.min(22, Math.max(8, ...tl.tasks.map(t => t.name.length)) + 2)
  const cells = Math.max(10, Math.min(80, width - labelW - 2))
  const sections = [...new Set(tl.tasks.map(t => t.section))]
  const rows: RenderChildren[] = []
  for (const [s, section] of sections.entries()) {
    const colour = HUES[s % HUES.length] ?? ACCENT
    if (section !== '') rows.push(<Text key={`s-${s}`} weight="bold" color={colour}>{section}</Text>)
    for (const [i, t] of tl.tasks.filter(x => x.section === section).entries()) {
      const bar = barOf(t, tl, cells)
      rows.push(
        <Text key={`t-${s}-${i}`} wrap="truncate-end">
          <Text dimColor>{fit(t.name, labelW - 1).padEnd(labelW)}</Text>
          <Text color={SEPARATOR}>│</Text>
          <Text>{' '.repeat(bar.offset)}</Text>
          <Text color={t.isCrit ? CORAL : colour}>{'━'.repeat(bar.length)}</Text>
          <Text dimColor>{` ${short(t.start)}–${short(t.end)}${tl.unit}`}</Text>
        </Text>,
      )
    }
  }
  return (
    <Box flexDirection="column" marginY={1}>
      {tl.title !== '' ? <Text weight="bold">{tl.title}</Text> : null}
      {rows}
      {axisRow(el, tl, labelW, cells)}
    </Box>
  )
}

const ZONE_LOOK: Record<ZoneCell['state'], { icon: keyof Icons | null; colour: string }> = {
  holds: { icon: 'ok', colour: GREEN },
  broken: { icon: 'error', colour: CORAL },
  running: { icon: 'running', colour: ACCENT },
  human: { icon: 'waiting', colour: AMBER },
  none: { icon: null, colour: MUTED },
}

function zoneCell(el: El, I: Icons, c: ZoneCell, key: string): RenderChildren {
  const { Text } = el
  const look = ZONE_LOOK[c.state]
  const mark = look.icon === null ? '·' : I[look.icon]
  return (
    <Text key={key} color={look.colour} dimColor={c.state === 'none'} wrap="truncate-end">
      {c.note !== '' ? `${mark} ${c.note}` : mark}
    </Text>
  )
}

/** Draws a diagram that `diagramOf` read. */
export function drawDiagram(el: El, I: Icons, d: Diagram, width: number): RenderElement {
  switch (d.kind) {
    case 'flow':
      return drawFlow(el, I, d.flow, width)
    case 'timeline':
      return drawTimeline(el, d.timeline, width)
    case 'zones':
      return drawZones(el, I, d.zones, width)
  }
}

/** Draws the zone board as a table, `width` columns wide. */
function drawZones(el: El, I: Icons, z: Zones, width: number): RenderElement {
  const { Box, Text } = el
  const axisW = Math.max(6, Math.min(12, Math.floor((width - 16) / Math.max(1, z.axes.length))))
  const columns = [{ title: 'PROPERTY' }, ...z.axes.map(a => ({ title: a.toUpperCase(), width: axisW }))]
  const rows = z.rows.map((r, i) => [
    <Text key={`p-${i}`} wrap="truncate-end">{r.property}</Text>,
    ...r.cells.map((c, j) => zoneCell(el, I, c, `z-${i}-${j}`)),
  ])
  const counts = (state: ZoneCell['state']) => z.rows.flatMap(r => r.cells).filter(c => c.state === state).length
  return (
    <Box flexDirection="column" marginY={1}>
      {table(el, 'zones', columns, rows, { colour: VIOLET, width: Math.min(width, 16 + axisW * z.axes.length) })}
      <Text dimColor>{`${I.ok} ${counts('holds')} hold   ${I.error} ${counts('broken')} broken   ${I.running} ${counts('running')} running   ${I.waiting} ${counts('human')} for you`}</Text>
    </Box>
  )
}
