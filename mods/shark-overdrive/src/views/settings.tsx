import type { RenderChildren } from 'claude-code'

import type { Icons } from '../ui/icons'
import { ACCENT, AMBER, CORAL, DEEP, GREEN, MUTED, STEEL, TRACK, VIOLET } from '../ui/palette'
import type { El, PanelSpec } from '../ui/panel'
import { panel, rowButton, rowHover, rule } from '../ui/panel'
import type { GroupName } from '../model/settings'

// The settings pane's look, in the side panel's pattern: a top header, then one
// framed block for each group of settings, then the Save block. Each setting is
// one row: its key and name, its choices as segments (the picked one lit), and a
// badge that says where its value comes from. Pure: no `$`.

export type Source = 'user' | 'default'

export type SettingRow = {
  key: string
  hotkey: string
  label: string
  choices: readonly string[]
  picked: string
  isChanged: boolean
  source: Source
  onPress: () => void
}

export const GROUPS: Record<GroupName, { title: string; icon: keyof Icons; colour: string; note: string }> = {
  look: { title: 'LOOK', icon: 'look', colour: ACCENT, note: 'how Claude looks' },
  panel: { title: 'SIDE PANEL', icon: 'dock', colour: VIOLET, note: 'the board beside the chat' },
  work: { title: 'WORK', icon: 'live', colour: GREEN, note: 'how a session runs' },
}

const SOURCE_LOOK: Record<Source, { colour: string; dim: boolean }> = {
  user: { colour: ACCENT, dim: false },
  default: { colour: MUTED, dim: true },
}

const LABEL_W = 22
const BADGE_W = 9
const pretty = (choice: string) => choice.replace(/,/g, ' · ')
const segmentsWidth = (choices: readonly string[]) => choices.reduce((n, c) => n + pretty(c).length + 3, 0)

/** All choices side by side, the picked one lit; amber when it is a change not yet saved. */
function segments(el: El, row: SettingRow, colour: string): RenderChildren {
  const { Text } = el
  const lit = row.isChanged ? AMBER : colour
  return (
    <Text wrap="truncate-end">
      {row.choices.map((c, i) =>
        c === row.picked ? (
          <Text key={`seg-${i}`} weight="bold" inverse color={lit}>{` ${pretty(c)} `}</Text>
        ) : (
          <Text key={`seg-${i}`} color={MUTED}>{` ${pretty(c)} `}</Text>
        ),
      )}
      <Text> </Text>
    </Text>
  )
}

/** Too many choices for the row: the picked one between arrows, and its place in the list. */
function stepper(el: El, row: SettingRow, colour: string): RenderChildren {
  const { Text } = el
  const at = row.choices.indexOf(row.picked) + 1
  return (
    <Text wrap="truncate-end">
      <Text color={MUTED}>◂ </Text>
      <Text weight="bold" color={row.isChanged ? AMBER : colour}>{pretty(row.picked)}</Text>
      <Text color={MUTED}>{` ▸  ${at}/${row.choices.length}`}</Text>
    </Text>
  )
}

function settingRow(el: El, row: SettingRow, colour: string, width: number): RenderChildren {
  const { Box, Text, Button } = el
  const valueWidth = Math.max(10, width - LABEL_W - BADGE_W - 2)
  const value = segmentsWidth(row.choices) <= valueWidth ? segments(el, row, colour) : stepper(el, row, colour)
  const badge = SOURCE_LOOK[row.source]
  return (
    <Box key={`row-${row.key}`} flexDirection="row" hover={rowHover(`row-${row.key}`)}>
      <Box width={LABEL_W} flexDirection="row" flexShrink={0} overflow="hidden">
        <Button key={`f-${row.key}-key`} hotkey={row.hotkey} plain label=" " onPress={row.onPress} />
        {rowButton(el, { key: `f-${row.key}`, scope: `row-${row.key}`, label: row.label, onPress: row.onPress })}
      </Box>
      <Box flexGrow={1} flexShrink={1} overflow="hidden">
        {value}
      </Box>
      <Box width={BADGE_W} flexShrink={0} justifyContent="flex-end">
        <Text color={badge.colour} dimColor={badge.dim}>{row.isChanged ? '● new' : row.source}</Text>
      </Box>
    </Box>
  )
}

/** One group of settings as a framed block. */
export function groupPanel(el: El, I: Icons, name: GroupName, rows: SettingRow[], width: number): RenderChildren {
  const { Text } = el
  const g = GROUPS[name]
  const changed = rows.filter(r => r.isChanged).length
  const keys = rows.length > 0 ? `${rows[0]?.hotkey}-${rows[rows.length - 1]?.hotkey}` : ''
  const spec: PanelSpec = {
    key: `group-${name}`,
    icon: I[g.icon],
    title: g.title,
    status: changed > 0 ? { text: `${changed} changed`, colour: AMBER } : { text: g.note, colour: MUTED },
    colour: g.colour,
    hasContent: true,
    keys: <Text dimColor>{`${keys} change`}</Text>,
    area: rows.map(r => settingRow(el, r, g.colour, width)),
  }
  return panel(el, spec, { framed: true, focused: false, width })
}

// ---- The top header -------------------------------------------------------------

export function settingsHeader(el: El, columns: number, focused: boolean, changed: number): RenderChildren {
  const { Box, Text } = el
  return (
    <Box key="top-header" flexDirection="column">
      <Box flexDirection="row" justifyContent="center">
        <Text weight="bold" color={ACCENT}>▲ SHARK</Text>
        <Text dimColor>{' · '}</Text>
        <Text weight="bold" color={STEEL}>SETTINGS</Text>
        {changed > 0 ? <Text weight="bold" color={AMBER}>{`  ● ${changed} to save`}</Text> : null}
      </Box>
      <Box flexDirection="row" justifyContent="center" gap={2}>
        {(['user', 'default'] as const).map(s => (
          <Text key={`legend-${s}`}>
            <Text color={SOURCE_LOOK[s].colour}>■ </Text>
            <Text dimColor>{s}</Text>
          </Text>
        ))}
        <Text dimColor>{focused ? '· esc close' : '· ctrl+x tab'}</Text>
      </Box>
      {rule(el, 'line-top', columns)}
    </Box>
  )
}

// ---- The Save block --------------------------------------------------------------

export type SaveData = {
  changed: number
  message: string
  onSave: () => void
  onClose: () => void
}

export function savePanel(el: El, I: Icons, d: SaveData, width: number): RenderChildren {
  const { Box, Text, Button } = el
  const isProblem = d.message.startsWith('Not saved')
  const spec: PanelSpec = {
    key: 'save',
    icon: I.save,
    title: 'SAVE',
    status: d.changed > 0 ? { text: `${d.changed} changed`, colour: AMBER } : { text: 'no changes', colour: MUTED },
    colour: d.changed > 0 ? AMBER : DEEP,
    hasContent: d.changed > 0,
    keys: <Text dimColor>s save</Text>,
    area: [
      <Text key="note" dimColor>Saves to your user settings (all your projects).</Text>,
      <Box key="buttons" flexDirection="row" gap={2} marginTop={1}>
        <Button key="save" label="Save" hotkey="s" variant="primary" onPress={d.onSave} />
        <Button key="close" label="Close" role="dismiss" onPress={d.onClose} />
        {d.message !== '' ? <Text color={isProblem ? CORAL : ACCENT} wrap="truncate-end">{d.message}</Text> : null}
      </Box>,
    ],
    footer: <Text key="tip" color={TRACK} wrap="truncate-end">{'Or type: /shark-settings tips off'}</Text>,
  }
  return panel(el, spec, { framed: true, focused: false, width })
}
