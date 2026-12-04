/** The top header of the board and its desktop widget line. */
import { UNSUPPORTED_KIT } from '../../model/health'
import type { SessionLook } from '../../model/session'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, STEEL } from '../../ui/palette'
import { rule, type El } from '../../ui/panel'
import type { RenderChildren, RenderElement } from 'claude-code'
import type { TestRun } from '../../../types'
import { LOOK_COLOUR, gateMark } from './session'

type TopData = {
  model: string
  look: SessionLook
  mode: string
  modeColour: string
  legend: { name: string; colour: string }[]
  focused: boolean
  columns: number
  kitUnsupported: boolean
}

type LegendItem = { name: string; colour: string }

const HINT = '· ctrl+x tab'

/** The width of a legend line in columns: each item is a square, a space and its name. */
const widthOf = (items: LegendItem[], gap: number, hint: boolean) =>
  items.reduce((n, i) => n + 2 + i.name.length, 0) + gap * (items.length - (hint ? 0 : 1)) + (hint ? HINT.length : 0)

/**
 * The legend line that fits in `columns`, one row: the hint goes first, then the gap gets smaller, then the names go.
 *
 * @param legend - The blocks, in their order.
 * @param focused - True when the pane holds the keys, so that the hint is not needed.
 * @param columns - The width of the pane body, in columns.
 * @returns The items to show (a name is "" when only its square fits), the gap between them, and whether the hint shows.
 * @example
 * legendLine(legend, false, 80) // { items: legend, gap: 2, hint: true }
 * legendLine(legend, false, 20) // { items: [{ name: '', … }, …], gap: 1, hint: false }
 */
export function legendLine(legend: LegendItem[], focused: boolean, columns: number) {
  const squares = legend.map(l => ({ ...l, name: '' }))
  const tries = [
    { items: legend, gap: 2, hint: !focused },
    { items: legend, gap: 2, hint: false },
    { items: legend, gap: 1, hint: false },
    { items: squares, gap: 1, hint: false },
  ]
  const fit = tries.find(t => widthOf(t.items, t.gap, t.hint) <= columns)
  if (fit) return fit
  const count = Math.max(0, Math.floor((columns + 1) / 3))
  return { items: squares.slice(0, count), gap: 1, hint: false }
}

/**
 * Draws the top header: the title with model, state and mode, the colour legend and a dull line.
 * When the kit is too old, one amber line says so here, where it shows whichever blocks are on (D-20261202-5528).
 */
export function topHeader(el: El, d: TopData): RenderChildren {
  const { Box, Text } = el
  const legend = legendLine(d.legend, d.focused, d.columns)
  return (
    <Box key="top-header" flexDirection="column">
      <Box flexDirection="row" justifyContent="center">
        <Text weight="bold" color={ACCENT}>▲ SHARK</Text>
        <Text dimColor>{' · '}</Text>
        <Text weight="bold" color={STEEL}>{d.model}</Text>
        <Text weight="bold" color={LOOK_COLOUR[d.look.kind]}>{` ${d.look.word}`}</Text>
        <Text dimColor>{' · '}</Text>
        <Text weight="bold" color={d.modeColour}>{d.mode}</Text>
      </Box>
      <Box flexDirection="row" justifyContent="center" gap={legend.gap}>
        {legend.items.map((l, i) => (
          <Text key={`legend-${i}`}>
            <Text color={l.colour}>{l.name === '' ? '■' : '■ '}</Text>
            <Text dimColor>{l.name}</Text>
          </Text>
        ))}
        {legend.hint ? <Text dimColor>{HINT}</Text> : null}
      </Box>
      {d.kitUnsupported ? (
        <Box flexDirection="row" justifyContent="center">
          <Text key="kit-unsupported" color={AMBER}>{UNSUPPORTED_KIT}</Text>
        </Box>
      ) : null}
      {rule(el, 'line-top', d.columns)}
    </Box>
  )
}

/** Draws the desktop widget as one glance line. */
export function widgetLine(el: El, I: Icons, open: number, running: number, gate: TestRun | null): RenderElement {
  const { Text } = el
  const mark = gate === null ? '–' : gateMark(gate, I)
  return (
    <Text color={open > 0 ? AMBER : STEEL}>
      {`${open > 0 ? `${I.waiting} ${open} waiting` : 'nothing waiting'} · ${running} lanes · gate ${mark}`}
    </Text>
  )
}
