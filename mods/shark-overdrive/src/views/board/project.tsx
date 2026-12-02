import type { TodoItem } from '../../model/board'
import { fit } from '../../model/format'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, MUTED } from '../../ui/palette'
import { rowButton, tabStrip, table, type El, type PanelSpec } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'
import type { Question } from '../../../types'
// One function per block: each returns the block's PanelSpec from plain data
// and callbacks. No `$` here; the board gathers the data.

// ---- Project: Questions, Todo and Backlog --------------------------------------

export const PROJECT_TABS = ['questions', 'todo', 'backlog'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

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
