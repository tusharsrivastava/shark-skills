/** The SESSION block of the board: tool activity, last test gate, changed files and the next item. */
import { BUCKET_MS, samplesOf } from '../../model/activity'
import { fit, seconds } from '../../model/format'
import type { SessionLook } from '../../model/session'
import { isPartial } from '../../model/test-run'
import { chartCells, sparkText } from '../../ui/braille'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, CORAL, MUTED } from '../../ui/palette'
import type { El, PanelSpec } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'
import type { Activity, Board, TestRun } from '../../../types'

type SonarData = { activity: Activity; width: number; isRaster: boolean }

/** Draws the tool-activity row: the counts get their width first and the chart takes the rest. */
export function sonarRow(el: El, I: Icons, d: SonarData): RenderChildren {
  const { Box, Text } = el
  const label = `${I.tools} tools    `
  const spanOf = (cols: number) => Math.round((cols * 2 * BUCKET_MS) / 60_000)
  const rough = Math.max(8, d.width - label.length - 14)
  const total = samplesOf(d.activity, rough * 2).reduce((a, b) => a + b, 0)
  const counts = ` ${total} · ${spanOf(rough)} min`
  const columns = Math.max(4, d.width - label.length - counts.length)
  const samples = samplesOf(d.activity, columns * 2)
  const Raster = el.Raster
  const chart =
    d.isRaster && Raster !== undefined ? (
      <Raster key="sonar" columns={columns} rows={1} cells={chartCells(samples, columns)} />
    ) : (
      <Text color={ACCENT} wrap="truncate-end">{sparkText(samples, columns)}</Text>
    )
  return (
    <Box key="sonar-row" flexDirection="row">
      <Text dimColor wrap="truncate-end">{label}</Text>
      {chart}
      <Text dimColor wrap="truncate-end">{counts}</Text>
    </Box>
  )
}

type SessionData = {
  board: Board
  lastGate: TestRun | null
  look: SessionLook
  width: number
  sonar: RenderChildren
  refresh: RenderChildren
}

const GATE_LOOK = { green: { icon: 'ok', colour: ACCENT }, red: { icon: 'error', colour: CORAL }, stale: { icon: 'warn', colour: AMBER }, none: { icon: 'warn', colour: AMBER } } as const

type GateIcons = Pick<Icons, 'ok' | 'warn' | 'error'> & Partial<Pick<Icons, 'half'>>

/** Gives the icon of the gate row: the half icon for a partial run, else the icon of the run's state. */
export const gateMark = (run: TestRun, I: GateIcons) => (isPartial(run) ? I.half : I[GATE_LOOK[run.state ?? 'stale'].icon])

/** Gives the gate's text and colour from the kit's test state, and treats a run without a state as stale. */
export function gateText(run: TestRun | null, I: GateIcons): { text: string; colour: string | undefined } {
  if (run === null) return { text: 'none yet', colour: undefined }
  const state = run.state ?? 'stale'
  const time = state === 'green' || state === 'red' ? (run.ms === undefined ? '' : `  ${seconds(run.ms)}`) : '  stale'
  const text = [gateMark(run, I), `${run.command}${time}`].filter(Boolean).join(' ')
  return isPartial(run) ? { text: `${text} · part`, colour: AMBER } : { text, colour: GATE_LOOK[state].colour }
}

function gateLine(el: El, I: Icons, d: SessionData): RenderChildren {
  const { Text } = el
  const g = d.lastGate
  const { text, colour } = gateText(g, I)
  return (
    <Text key="gate" wrap="truncate-end">
      <Text dimColor>{`${I.gate} gate     `}</Text>
      <Text color={colour} dimColor={g === null}>{fit(text, d.width - 11)}</Text>
    </Text>
  )
}

function changedLine(el: El, I: Icons, b: Board): RenderChildren {
  const { Text } = el
  const text = b.changed === null ? 'no git' : b.changed === 0 ? 'none' : `${b.changed} ${b.changed === 1 ? 'file' : 'files'}`
  return (
    <Text key="changed" wrap="truncate-end">
      <Text dimColor>{`${I.changed} changed  `}</Text>
      <Text color={b.changed !== null && b.changed > 0 ? AMBER : undefined}>{text}</Text>
      <Text dimColor>{b.branch === null ? '' : `  ${I.branch} ${b.branch}`}</Text>
    </Text>
  )
}

/** The colour of each look of the session. */
export const LOOK_COLOUR = { working: ACCENT, background: AMBER, needs: AMBER, idle: MUTED } as const
const LOOK_ICON: Record<SessionLook['kind'], (I: Icons) => string> = { working: I => `${I.running} `, background: I => `${I.running} `, needs: I => `${I.warn} `, idle: () => '' }

/** Makes the SESSION block from the board and the last gate. */
export function sessionPanel(el: El, I: Icons, d: SessionData): PanelSpec {
  const { Box, Text } = el
  const next =
    d.board.handoffPath === null ? null : (
      <Text key="next" wrap="truncate-end">
        <Text dimColor>{`${I.next} next     `}</Text>
        {fit(d.board.next[0] ?? '—', d.width - 11)}
      </Text>
    )
  return {
    key: 'session',
    icon: I.session,
    title: 'SESSION',
    status: { text: `${LOOK_ICON[d.look.kind](I)}${d.look.text}`, colour: LOOK_COLOUR[d.look.kind] },
    colour: ACCENT,
    hasContent: true,
    keys: d.refresh,
    area: (
      <Box flexDirection="column">
        {d.sonar}
        {gateLine(el, I, d)}
        {changedLine(el, I, d.board)}
        {next}
      </Box>
    ),
  }
}
