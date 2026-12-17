/** The PROJECT block of the board: the questions of the decisions store, and the Todo and Backlog items. */
import type { TodoItem } from '../../model/board'
import { fit } from '../../model/format'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, MUTED } from '../../ui/palette'
import { frameRows, rowButton, tabStrip, table, type El, type PanelSpec } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'
import type { Question } from '../../../types'
const PROJECT_TABS = ['questions', 'todo', 'backlog'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

type ProjectData = {
  questions: Question[]
  todo: TodoItem[]
  backlog: TodoItem[]
  tab: ProjectTab
  width: number
  height?: number
  selected: number
  onTab: (tab: ProjectTab) => () => void
  onExplain: (i: number, q: Question) => () => void
  onExplainAll: () => void
  onAnswer: () => void
  selectedTodo: string | null
  onStart: (item: TodoItem) => () => void
  onToBacklog: () => void
}

/** The key that selects a Todo item: its id, else its text. */
export const todoKey = (item: TodoItem) => item.id ?? item.text

const KIND_W = 11
const kindOf = (q: Question) =>
  q.isDefault ? { icon: 'ok', word: 'default', colour: MUTED } as const
  : { icon: 'waiting', word: 'decide', colour: AMBER } as const
const TODO_KIND = { current: { icon: 'running', word: 'current', colour: ACCENT }, next: { icon: 'next', word: 'next', colour: MUTED }, backlog: { icon: 'clock', word: 'backlog', colour: MUTED } } as const
const MAX_ROWS_FOR_NUMBER_KEYS = 9
const TABS_ROWS = 1
const TABLE_HEAD_ROWS = 2
const BAR_CELLS = 3
const GAP_MIN_ROWS = 12

/** The list rows that a block of this height has room for; no limit without a fixed height. */
function listRoom(height: number | undefined): number {
  if (height === undefined) return Infinity
  const gap = height < GAP_MIN_ROWS ? 0 : 1
  return Math.max(1, height - frameRows(height) - TABS_ROWS - gap - TABLE_HEAD_ROWS)
}

/**
 * The window of rows to show: all when they fit, else a window that holds the selected row, with a row left for
 * "+N more" (T-20261202-522b).
 *
 * @example
 * shownRange(4, 2, 2) // { start: 2, end: 3 }
 */
export function shownRange(count: number, selected: number, room: number): { start: number; end: number } {
  if (count <= Math.min(MAX_ROWS_FOR_NUMBER_KEYS, room)) return { start: 0, end: count }
  const size = Math.max(1, Math.min(MAX_ROWS_FOR_NUMBER_KEYS, room - 1))
  const start = Math.min(Math.max(0, selected - size + 1), count - size)
  return { start, end: start + size }
}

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
  const { start, end } = shownRange(d.questions.length, d.selected, listRoom(d.height))
  const more = d.questions.length - (end - start)
  const rows = d.questions.slice(start, end).map((q, at) => {
    const i = start + at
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
  const selected = items.findIndex(item => item.kind !== 'backlog' && todoKey(item) === d.selectedTodo)
  const { start, end } = shownRange(items.length, Math.max(0, selected), listRoom(d.height))
  const more = items.length - (end - start)
  const rows = items.slice(start, end).map((item, at) => {
    const i = start + at
    const kind = TODO_KIND[item.kind]
    return [
      numbered(el, { key: `todo-${i}`, scope: `todo-r${i}`, number: i + 1, mark: i === selected ? '▸' : ' ', label: fit(item.text, Math.max(7, d.width - KIND_W - 5)), weight: i === selected ? 'bold' : undefined, onPress: d.onStart(item) }),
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

function todoFooter(el: El, d: ProjectData): RenderChildren {
  const { Box, Button, Text } = el
  const canMove = d.todo.some(item => item.id !== undefined && todoKey(item) === d.selectedTodo)
  return (
    <Box key="footer" flexDirection="row" justifyContent="space-between">
      <Text dimColor>1-9 select, again to start</Text>
      {canMove ? <Button key="to-backlog" hotkey="k" plain dimColor label="to backlog" onPress={d.onToBacklog} /> : <Text dimColor>k: to backlog</Text>}
    </Box>
  )
}

function tabList(d: ProjectData, tab: 'todo' | 'backlog') {
  return tab === 'todo' ? { items: d.todo, title: 'TODO', empty: 'No todo items' } : { items: d.backlog, title: 'BACKLOG', empty: 'No backlog items' }
}

function tabArea(el: El, I: Icons, d: ProjectData): RenderChildren {
  const { Text } = el
  if (d.tab === 'questions') return d.questions.length > 0 ? questionTable(el, I, d) : <Text dimColor>{`${I.ok} No open questions`}</Text>
  const { items, title, empty } = tabList(d, d.tab)
  return items.length > 0 ? todoTable(el, I, d, items, title) : <Text dimColor>{`${I.ok} ${empty}`}</Text>
}

function tabLabels(d: ProjectData): Record<ProjectTab, string> {
  const labels = (dot: string) => ({ questions: `Questions${dot}${d.questions.length}`, todo: `Todo${dot}${d.todo.length}`, backlog: `Backlog${dot}${d.backlog.length}` })
  const spaced = labels(' · ')
  const cells = Object.values(spaced).join('').length + '  '.length + BAR_CELLS * (PROJECT_TABS.length - 1)
  return cells <= d.width ? spaced : labels('·')
}

function projectTabs(el: El, d: ProjectData): RenderChildren {
  const counts = tabLabels(d)
  const tabs = PROJECT_TABS.map(id => ({ id, label: counts[id], press: { onPress: d.onTab(id) } }))
  return tabStrip(el, 'project-tabs', tabs, d.tab, true)
}

/** Makes the PROJECT block: a tab strip, then the open questions or the items of the handoff file. */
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
    footer: d.tab === 'questions' ? questionsFooter(el, d) : d.tab === 'backlog' ? <Text key="footer" dimColor>1-9 move one to Todo</Text> : todoFooter(el, d),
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
