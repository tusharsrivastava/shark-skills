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

/**
 * Draws the top header: the title with model, state and mode, the colour legend and a dull line.
 * When the kit is too old, one amber line says so here, where it shows whichever blocks are on (D-20261202-5528).
 */
export function topHeader(el: El, d: TopData): RenderChildren {
  const { Box, Text } = el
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
      <Box flexDirection="row" justifyContent="center" gap={2}>
        {d.legend.map(l => (
          <Text key={`legend-${l.name}`}>
            <Text color={l.colour}>■ </Text>
            <Text dimColor>{l.name}</Text>
          </Text>
        ))}
        {d.focused ? null : <Text dimColor>· ctrl+x tab</Text>}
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
