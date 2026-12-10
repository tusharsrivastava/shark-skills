/** The SESSION block of the board: tool activity, last test gate, changed files and the next item. */
import { BUCKET_MS, samplesOf } from '../../model/activity'
import { fit, seconds } from '../../model/format'
import { fitPresence, presenceOf, type PresenceInput, type PresenceState, type PresenceTone, type Seg } from '../../model/presence'
import { testMark } from '../../model/tests'
import type { SessionLook } from '../../model/session'
import { chartCells, sparkText } from '../../ui/braille'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, BRIGHT, CORAL, GREEN, MUTED, ORANGE, STEEL, VIOLET } from '../../ui/palette'
import { rowButton, rowHover, type El, type PanelSpec } from '../../ui/panel'
import { musicPart, type MusicData } from './music'
import type { RenderChildren } from 'claude-code'
import type { Activity, Board, Ship, TestRun } from '../../../types'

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
  onShip?: () => void
  presence: PresenceInput
  /** The `p` key: turns away mode on or off. */
  onTogglePresence?: () => void
  /** The music part; none when the `music` setting is off. */
  music?: MusicData
}

const GATE_COLOUR = { green: ACCENT, red: CORAL, stale: AMBER, none: AMBER } as const

type GateIcons = Pick<Icons, 'ok' | 'warn' | 'error'> & Partial<Pick<Icons, 'half'>>

/** Gives the icon of the gate row: the mark of the kit's test answer, the same as in the tests row. */
export const gateMark = (run: TestRun, I: GateIcons) => I[testMark(run)]

/** Gives the gate's text and colour from the kit's test answer, as it is. */
export function gateText(run: TestRun | null, I: GateIcons): { text: string; colour: string | undefined } {
  if (run === null) return { text: '-', colour: undefined }
  const state = run.state
  const time = state === 'green' || state === 'red' ? (run.ms === undefined ? '' : `  ${seconds(run.ms)}`) : '  stale'
  const text = [gateMark(run, I), `${run.command}${time}`].filter(Boolean).join(' ')
  return run.verdict === 'partial' ? { text: `${text} · part`, colour: AMBER } : { text, colour: GATE_COLOUR[state] }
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

const TONE_COLOUR: Record<PresenceTone, string> = { accent: ACCENT, amber: AMBER, green: GREEN, coral: CORAL, steel: STEEL, orange: ORANGE, violet: VIOLET, bright: BRIGHT }
const PRESENCE_ICON: Record<PresenceState, (I: Icons) => string> = { here: I => I.presence, away: I => I.presenceAway, standby: I => I.presenceStandby }

const segTexts = (Text: El['Text'], segs: Seg[]) =>
  segs.flatMap((seg, i) => [
    ...(seg.lead === undefined ? [] : [<Text key={`${i}-lead`} color={MUTED} dimColor>{seg.lead}</Text>]),
    <Text key={`${i}-${seg.text}`} color={seg.tone === null ? MUTED : TONE_COLOUR[seg.tone]}>{seg.text}</Text>,
  ])

/**
 * Draws the presence row: the icon and label, then a column with the state word, its words and the key hint. A second
 * line of words sits in the same column, so its first character is under the first character of the state word.
 */
function presenceLine(el: El, I: Icons, d: SessionData): RenderChildren {
  const { Box, Text } = el
  const view = presenceOf(d.presence)
  const label = `${PRESENCE_ICON[view.icon](I)} presence `
  const { first, second, hint } = fitPresence(view, d.width - label.length)
  return (
    <Box key="presence" flexDirection="row">
      <Box flexShrink={0}>
        <Text dimColor>{label}</Text>
      </Box>
      <Box key="presence-body" flexDirection="column" flexGrow={1}>
        <Box key="presence-first" flexDirection="row" justifyContent="space-between">
          <Text wrap="truncate-end">{segTexts(Text, first)}</Text>
          {hint === null ? null : (
            <Box flexShrink={0} marginLeft={2}>
              <el.Button key="presence-toggle" hotkey="p" plain dimColor label={view.toggleTo} onPress={d.onTogglePresence ?? (() => {})} />
            </Box>
          )}
        </Box>
        {second.length === 0 ? null : (
          <Box key="presence-second">
            <Text wrap="truncate-end">{segTexts(Text, second)}</Text>
          </Box>
        )}
      </Box>
    </Box>
  )
}

function changedLine(el: El, I: Icons, b: Board): RenderChildren {
  const { Text } = el
  const text = b.changed === null ? 'no git' : b.changed === 0 ? '-' : `${b.changed} ${b.changed === 1 ? 'file' : 'files'}`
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

/**
 * Gives the text and the colour of the ship row from the kit's answer.
 *
 * @example
 * shipText({ state: 'shippable', shipped: '0.3.3', next: '0.4.0', factors: [], firstFactor: null }) // 'shipped 0.3.3 · shippable 0.4.0'
 */
export function shipText(s: Ship): { text: string; head: string; tail: string; colour: string } {
  const parts = (head: string, tail: string, colour: string) => ({ text: `${head}${tail}`, head, tail, colour })
  if (s.state === 'multi-repo') return parts('multi-repo', ' · click for status', MUTED)
  if (s.state === 'shipped') return parts(`shipped ${s.shipped}`, '', ACCENT)
  const tail = SHIP_TAILS[s.state](s)
  return parts(`next ${s.next ?? '?'}`, ` · ${tail}`, s.state === 'shippable' ? ACCENT : AMBER)
}

type Release = Exclude<Ship, { state: 'multi-repo' }>
const countOf = (n: number | undefined) => (n === undefined ? '' : ` (${n})`)
/** The words after the version for each state of a release that is not shipped. */
const SHIP_TAILS: Record<Exclude<Release['state'], 'shipped'>, (s: Release) => string> = {
  shippable: () => 'shippable',
  'not-pushed': s => `not pushed${countOf(s.sync?.ahead)}`,
  'not-pulled': s => `not pulled${countOf(s.sync?.behind)}`,
  'not-ready': s => `not ready: ${s.firstFactor?.text ?? '?'}${countOf(s.firstFactor?.count)}`,
}

/**
 * The ship row, as a list row: the version is a quiet button, the state is coloured text beside it, and the whole row
 * is grey on hover. A press adds the line that asks Claude why, so that the person can override.
 */
function shipLine(el: El, I: Icons, ship: Ship, d: SessionData): RenderChildren {
  const { Box, Text } = el
  const { head, tail, colour } = shipText(ship)
  const shown = { text: fit(tail, Math.max(0, d.width - 11 - head.length)), colour }
  return (
    <Box key="ship-row" flexDirection="row" hover={rowHover('ship-row')}>
      <Text dimColor>{`${I.next} ship     `}</Text>
      {rowButton(el, { key: 'ship', scope: 'ship-row', label: head, tail: shown, onPress: d.onShip ?? (() => {}) })}
    </Box>
  )
}

/** Makes the SESSION block from the board and the last gate. The ship row stands in place of the next row. */
export function sessionPanel(el: El, I: Icons, d: SessionData): PanelSpec {
  const { Box, Text } = el
  const ship = d.board.ship ?? null
  const next =
    ship !== null ? shipLine(el, I, ship, d) : d.board.handoffPath === null ? null : (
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
        {presenceLine(el, I, d)}
        {d.sonar}
        {gateLine(el, I, d)}
        {changedLine(el, I, d.board)}
        {next}
        {d.music === undefined ? null : musicPart(el, d.music)}
      </Box>
    ),
  }
}
