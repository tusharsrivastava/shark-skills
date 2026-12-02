import type { RenderChildren, RenderElement } from 'claude-code'

import type { Activity, Board, Lane, Question, TestRun } from '../types'
import { fit, laneName, minutes, seconds } from '../src/model/format'
import { isPartial } from '../src/views/board/health'
import type { Icons } from '../src/ui/icons'
import { ACCENT, AMBER, CORAL, MUTED, STEEL, VIOLET } from '../src/ui/palette'
import type { El, PanelSpec } from '../src/ui/panel'
import { rowButton, rule, table, tabStrip } from '../src/ui/panel'
import type { SessionLook } from './session-state'
import { BUCKET_MS, chartCells, samplesOf, sparkText } from './sonar'

// One function per block: each returns the block's PanelSpec from plain data
// and callbacks. No `$` here; the board gathers the data.

// ---- Project: Questions, Todo and Backlog --------------------------------------

export const PROJECT_TABS = ['questions', 'todo', 'backlog'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]
/** An item of the handoff file: the current one (the first of Next), one that comes next, or one of the Backlog. */
export type TodoItem = { text: string; kind: 'current' | 'next' | 'backlog' }

export type ProjectData = {
  questions: Question[]
  todo: TodoItem[]
  backlog: TodoItem[]
  tab: ProjectTab
  width: number
  height?: number // the rows of the block; none when it is not docked
  selected: number // the row that `a` answers
  onTab: (tab: ProjectTab) => () => void // a click, or `w` for the next tab
  onExplain: (i: number, q: Question) => () => void // a click or its number
  onExplainAll: () => void // `e`
  onAnswer: () => void // `a`
  onStart: (text: string) => () => void // a click or its number on Todo and Backlog: adds a line, never sends
}

// The KIND column: a question for the owner, or a default taken for the owner to
// confirm (decisions.mjs ask --default); an icon and a word, in its own colour.
const KIND_W = 11
const kindOf = (q: Question) =>
  q.isDefault ? { icon: 'ok', word: 'default', colour: MUTED } as const
  : { icon: 'waiting', word: 'decide', colour: AMBER } as const
const TODO_KIND = { current: { icon: 'running', word: 'current', colour: ACCENT }, next: { icon: 'next', word: 'next', colour: MUTED }, backlog: { icon: 'clock', word: 'backlog', colour: MUTED } } as const
const MAX_ROWS = 9 // the number keys `1-9`

/** A list row with a number key: the number and the mark are a button with the hotkey, the text is a row button. */
function numbered(el: El, d: Parameters<typeof rowButton>[1] & { number: number; mark: string }): RenderChildren {
  const { Box, Button } = el
  return (
    <Box key={`${d.key}-row`} flexDirection="row">
      <Button key={`${d.key}-key`} hotkey={String(d.number)} plain dimColor={d.dimColor === true ? true : undefined} weight={d.weight} label={d.mark} onPress={d.onPress} />
      {rowButton(el, d)}
    </Box>
  )
}

function questionTable(el: El, I: Icons, d: ProjectData): RenderChildren {
  const { Text } = el
  const shown = d.questions.slice(0, MAX_ROWS)
  const more = d.questions.length - shown.length
  const rows = shown.map((q, i) => {
    const kind = kindOf(q)
    return [
      numbered(el, { key: `explain-${i}`, scope: `questions-r${i}`, number: i + 1, mark: i === d.selected ? '▸' : ' ', label: fit(q.text, Math.max(7, d.width - KIND_W - 5)), weight: i === d.selected ? 'bold' : undefined, dimColor: q.isDefault, onPress: d.onExplain(i, q) }),
      <Text key={`kind-${i}`} color={kind.colour} wrap="truncate-end">{`${I[kind.icon]} ${kind.word}`}</Text>,
    ]
  })
  return [
    table(el, 'questions', [{ title: '#  QUESTION' }, { title: 'KIND', width: KIND_W }], rows, { colour: AMBER, width: d.width }),
    more > 0 ? <Text key="more" dimColor>{`+${more} more`}</Text> : null,
  ]
}

function todoTable(el: El, I: Icons, d: ProjectData, items: TodoItem[], title: string): RenderChildren {
  const { Text } = el
  const shown = items.slice(0, MAX_ROWS)
  const more = items.length - shown.length
  const rows = shown.map((item, i) => {
    const kind = TODO_KIND[item.kind]
    return [
      numbered(el, { key: `todo-${i}`, scope: `todo-r${i}`, number: i + 1, mark: ' ', label: fit(item.text, Math.max(7, d.width - KIND_W - 5)), onPress: d.onStart(item.text) }),
      <Text key={`todo-kind-${i}`} color={kind.colour} wrap="truncate-end">{`${I[kind.icon]} ${kind.word}`}</Text>,
    ]
  })
  return [
    table(el, 'todo', [{ title: `#  ${title}` }, { title: 'KIND', width: KIND_W }], rows, { colour: ACCENT, width: d.width }),
    more > 0 ? <Text key="more" dimColor>{`+${more} more`}</Text> : null,
  ]
}

function questionsFooter(el: El, d: ProjectData): RenderChildren {
  const { Box, Button, Text } = el
  const open = d.questions.length
  return (
    <Box key="footer" flexDirection="row" justifyContent="space-between">
      {open > 0 ? <Button key="explain-all" hotkey="e" plain dimColor label="explain all" onPress={d.onExplainAll} /> : <Text dimColor>e: explain all</Text>}
      <Box flexDirection="row" gap={1}>
        <Text dimColor>1-9 explain one</Text>
        {open > 0 ? <Button key="answer" hotkey="a" plain dimColor label="answer" onPress={d.onAnswer} /> : <Text dimColor>a: answer</Text>}
      </Box>
    </Box>
  )
}

/** The list of a tab: its items, its title and the line of an empty one. */
function tabList(d: ProjectData, tab: 'todo' | 'backlog') {
  return tab === 'todo' ? { items: d.todo, title: 'TODO', empty: 'No todo items' } : { items: d.backlog, title: 'BACKLOG', empty: 'No backlog items' }
}

function tabArea(el: El, I: Icons, d: ProjectData): RenderChildren {
  const { Text } = el
  if (d.tab === 'questions') return d.questions.length > 0 ? questionTable(el, I, d) : <Text dimColor>{`${I.ok} No open questions`}</Text>
  const { items, title, empty } = tabList(d, d.tab)
  return items.length > 0 ? todoTable(el, I, d, items, title) : <Text dimColor>{`${I.ok} ${empty}`}</Text>
}

const BAR_CELLS = 3 // a bar between two tabs, with its gaps
const GAP_MIN_ROWS = 12 // a shorter block keeps its rows for the list

/** The labels of the tabs with their counts; without the spaces around the dot when the strip is too wide. */
function tabLabels(d: ProjectData): Record<ProjectTab, string> {
  const labels = (dot: string) => ({ questions: `Questions${dot}${d.questions.length}`, todo: `Todo${dot}${d.todo.length}`, backlog: `Backlog${dot}${d.backlog.length}` })
  const spaced = labels(' · ')
  const cells = Object.values(spaced).join('').length + '  '.length + BAR_CELLS * (PROJECT_TABS.length - 1)
  return cells <= d.width ? spaced : labels('·')
}

/** The tab strip; a click opens a tab. */
function projectTabs(el: El, d: ProjectData): RenderChildren {
  const counts = tabLabels(d)
  const tabs = PROJECT_TABS.map(id => ({ id, label: counts[id], press: { onPress: d.onTab(id) } }))
  return tabStrip(el, 'project-tabs', tabs, d.tab, true)
}

/** The PROJECT block: a tab strip, then the questions of the decisions store, or the items of the handoff file. */
export function projectPanel(el: El, I: Icons, d: ProjectData): PanelSpec {
  const { Box, Button, Text } = el
  const next = PROJECT_TABS[(PROJECT_TABS.indexOf(d.tab) + 1) % PROJECT_TABS.length] ?? 'questions'
  const open = d.questions.length
  const rows = d.tab === 'questions' ? d.questions : d[d.tab]
  return {
    key: 'waiting',
    icon: I.waiting,
    title: 'PROJECT',
    ...(open > 0 ? { status: { text: `${open} open` } } : {}),
    colour: AMBER,
    hasContent: rows.length > 0,
    keys: <Button key="next-tab" hotkey="w" plain dimColor label="tab" onPress={d.onTab(next)} />,
    footer: d.tab === 'questions' ? questionsFooter(el, d) : <Text key="footer" dimColor>1-9 start one</Text>,
    area: (
      <Box flexDirection="column">
        {projectTabs(el, d)}
        <Box key="project-list" flexDirection="column" marginTop={d.height !== undefined && d.height < GAP_MIN_ROWS ? 0 : 1}>
          {tabArea(el, I, d)}
        </Box>
      </Box>
    ),
  }
}

// ---- Lanes -----------------------------------------------------------------

export type LanesData = { lanes: Lane[]; now: number; width: number }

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

// ---- Session ---------------------------------------------------------------

export type SonarData = { activity: Activity; width: number; isRaster: boolean }

/** tools per 10 s: the counts are sized first and the chart takes the rest, so the row never wraps. */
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

export type SessionData = {
  board: Board
  lastGate: TestRun | null // the kit's test record
  look: SessionLook
  width: number
  sonar: RenderChildren
  refresh: RenderChildren // the refresh key, made by the board (it needs `$`)
}

const GATE_LOOK = { green: { icon: 'ok', colour: ACCENT }, red: { icon: 'error', colour: CORAL }, stale: { icon: 'warn', colour: AMBER }, none: { icon: 'warn', colour: AMBER } } as const

type GateIcons = Pick<Icons, 'ok' | 'warn' | 'error'> & Partial<Pick<Icons, 'half'>>

const gateMark = (run: TestRun, I: GateIcons) => (isPartial(run) ? I.half : I[GATE_LOOK[run.state ?? 'stale'].icon])

/** The gate's text and colour from the kit's test state; a run that is not of the code as it is now is stale. */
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

const LOOK_COLOUR = { working: ACCENT, background: AMBER, needs: AMBER, idle: MUTED } as const
const LOOK_ICON: Record<SessionLook['kind'], (I: Icons) => string> = { working: I => `${I.running} `, background: I => `${I.running} `, needs: I => `${I.warn} `, idle: () => '' }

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

// ---- The top header and the widget -----------------------------------------

export type TopData = {
  model: string
  look: SessionLook
  mode: string
  modeColour: string
  legend: { name: string; colour: string }[]
  focused: boolean
  columns: number
}

/** "▲ SHARK · OPUS 5.5 WORKS · DIRECT", the colour legend, and a dull line. */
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
      {rule(el, 'line-top', d.columns)}
    </Box>
  )
}

/** The desktop widget: one glance line. */
export function widgetLine(el: El, I: Icons, open: number, running: number, gate: TestRun | null): RenderElement {
  const { Text } = el
  const mark = gate === null ? '–' : gateMark(gate, I)
  return (
    <Text color={open > 0 ? AMBER : STEEL}>
      {`${open > 0 ? `${I.waiting} ${open} waiting` : 'nothing waiting'} · ${running} lanes · gate ${mark}`}
    </Text>
  )
}
