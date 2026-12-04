import { fit, laneName, minutes } from '../../model/format'
import type { Icons } from '../../ui/icons'
import { ACCENT, CORAL, STEEL, VIOLET } from '../../ui/palette'
import type { El, PanelSpec } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'
/** The LANES block of the board: one row for each agent lane. */
import type { Lane } from '../../../types'

type LanesData = { lanes: Lane[]; now: number; width: number }

const LANE_LOOK = {
  running: { colour: ACCENT, icon: 'running' },
  completed: { colour: STEEL, icon: 'ok' },
  failed: { colour: CORAL, icon: 'error' },
  stopped: { colour: CORAL, icon: 'error' },
} as const

function laneRow(el: El, I: Icons, l: Lane, i: number, d: LanesData): RenderChildren {
  const { Text } = el
  const look = LANE_LOOK[l.status]
  const name = laneName(l.type)
  return (
    <Text key={`l-${i}`} wrap="truncate-end">
      <Text color={look.colour}>{`${I[look.icon]} ${name}`}</Text>
      <Text dimColor>{`  ${minutes((l.endedAt ?? d.now) - l.startedAt)}  `}</Text>
      <Text dimColor={l.status !== 'running'}>{fit(l.goal, Math.max(8, d.width - name.length - 14))}</Text>
    </Text>
  )
}

/** Makes the LANES block from the lanes and the time now. */
export function lanesPanel(el: El, I: Icons, d: LanesData): PanelSpec {
  const { Box, Text } = el
  const rows = d.lanes.slice(-8)
  const running = rows.filter(l => l.status === 'running').length
  return {
    key: 'lanes',
    icon: I.lanes,
    title: 'LANES',
    status: { text: running > 0 ? `${running} running` : 'none running' },
    colour: VIOLET,
    hasContent: rows.length > 0,
    keys: <Text dimColor>{`${rows.length} total`}</Text>,
    area:
      rows.length === 0 ? (
        <Text dimColor>No agents run now.</Text>
      ) : (
        <Box flexDirection="column">{rows.map((l, i) => laneRow(el, I, l, i, d))}</Box>
      ),
  }
}
