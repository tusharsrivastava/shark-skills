import type { On } from 'claude-code'
import { describe, expect, test, type Mounted } from 'claude-code/testing'

import { iconSet } from '../src/ui/icons'
import { BASELINE, BRIGHT, HOVER } from '../src/ui/palette'
import { projectPanel } from '../src/views/board/project'

// Owner request 2026-12-01: the PROJECT block has three tabs: Questions, Todo (the handoff Next) and Backlog (D-20261201-d74f).
const QUESTION = { id: 'D-20261201-aaaa', text: 'Cap the grade?', isDefault: false }
const baseBoard = { questions: [QUESTION], next: [], queue: 0, handoffPath: 'HANDOFF.md', branch: 'next', changed: 0 }
let board: Record<string, unknown> = baseBoard
const stored = (key: string) => ({ value: key === 'board' ? { shape: 'board-1', value: board } : undefined, version: 1 })
const pane = (bodyRows: number, bodyColumns = 80) =>
  ({
    plugin: 'shark-overdrive',
    component: 'Pane',
    requestId: 'shark-board',
    props: { title: 'shark', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} },
    surface: 'terminal',
  }) as const

const setup = (on: On, box = '') => {
  const calls: unknown[][] = []
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('state.get', (_, e) => ({ value: stored(e.key) }))
  on('prompt.read', () => ({ value: { text: box, attachments: [] } }) as never)
  on('prompt.fill', (_, e) => { calls.push(['fill', e.text, e.mode]); return { isFilled: true } as never })
  on('prompt.submit', (_, e) => { calls.push(['submit', e.text]); return { isSubmitted: true } as never })
  return calls
}
const openTab = async (ui: Mounted<'terminal', 'Pane'>, id: 'questions' | 'todo' | 'backlog') => {
  if (await ui.find({ key: `tab-${id}` })) await ui.press({ key: `tab-${id}` })
}
const todoTab = (ui: Mounted<'terminal', 'Pane'>) => openTab(ui, 'todo')
const TABS = ['questions', 'todo', 'backlog'] as const

describe('the PROJECT block', () => {
  test('a board stored without a backlog shows Next only on Todo, and nothing throws', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A', 'Ship B'] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    await todoTab(ui)
    expect(await ui.find({ key: 'todo-1' })).toBeDefined()
    expect(await ui.find({ key: 'todo-2' })).toBeUndefined()
    expect((await ui.find({ key: 'todo-0' }))?.props.label).toContain('Ship A')
    await ui.unmount()
  })

  // Owner, 2026-12-02: three tabs; `w` is on the next one, a click opens any.
  test('w steps through the three tabs and the count stays', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'], backlog: ['Add B', 'Add C'] }
    setup(on)
    const ui = await $.ui.mount(pane(60, 46))
    await openTab(ui, 'questions')
    for (const [i, open] of TABS.entries()) {
      const next = TABS[(i + 1) % TABS.length] ?? 'questions'
      expect((await ui.find({ type: 'Text', text: /PROJECT/ }))?.text).toContain('1 open')
      expect((await ui.find({ key: 'project-tabs' }))?.text.replace(/\s+/g, '')).toBe('Questions·1│Todo·1│Backlog·2')
      const keys = (await ui.findAll({ type: 'Button' })).filter(b => b.props.hotkey === 'w').map(b => [b.key, b.props.label])
      expect([open, keys]).toEqual([open, [['next-tab', 'tab']]])
      await ui.press({ key: 'next-tab' })
      expect([open, await ui.find({ key: `tab-${next}` }) === undefined]).toEqual([open, true])
    }
    expect(await ui.find({ key: 'explain-0' })).toBeDefined()
    await openTab(ui, 'backlog')
    expect(await ui.find({ key: 'todo-1' })).toBeDefined()
    await ui.unmount()
  })

  // Seen 2026-12-02: "Todo · 4 Backlog · 2" read as "4 Backlog", and the list had no line above it.
  test('a bar between the tabs, and an empty line under them where the block has the room', async ($, on) => {
    board = { ...baseBoard, questions: [], next: ['n'], backlog: ['b'] }
    setup(on)
    for (const [columns, label] of [[60, 'Todo · 1'], [46, 'Todo · 1'], [42, 'Todo·1']] as const) {
      const ui = await $.ui.mount(pane(60, columns))
      await openTab(ui, 'questions')
      expect((await ui.findAll({ type: 'Text', text: /^│$/ })).length).toBe(2)
      const open = (await ui.find({ type: 'Text', text: /^ Questions/ }))?.props
      expect([open?.color, open?.backgroundColor, open?.inverse ?? false]).toEqual([BRIGHT, BASELINE, false])
      expect((await ui.find({ key: 'project-tabs' }))?.text).toBe(` Questions${label.includes(' ') ? ' · ' : '·'}0 │${label}│${label.replace('Todo', 'Backlog')}`)
      expect((await ui.find({ key: 'tab-todo' }))?.props.label).toBe(label)
      expect((await ui.find({ key: 'project-list' }))?.props.marginTop).toBe(1)
      expect(await ui.find({ type: 'Text', text: /No open questions$/ })).toBeDefined()
      await ui.unmount()
    }
    const short = projectPanel({ Box: 'Box', Text: 'Text', Button: 'Button' } as never, iconSet('plain'), { questions: [], todo: [], backlog: [], tab: 'todo', width: 50, height: 11, selected: 0, onTab: () => () => {}, onStart: () => () => {}, onExplain: () => () => {}, onExplainAll: () => {}, onAnswer: () => {}, selectedTodo: null, onToBacklog: () => {} })
    expect(JSON.stringify(short.area)).toContain('"marginTop":0')
    // The terminal inverts a button under the pointer: the swapped colours then draw as the quiet look (seen in a real session).
    expect(JSON.stringify(short.area)).toContain(`"hover":${JSON.stringify({ color: HOVER, backgroundColor: BRIGHT })}`)
  })

  test('the tabs fit the width at 46 columns on each tab, with counts of two digits; an empty list says 0', async ($, on) => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`)
    setup(on)
    for (const n of [0, 12]) {
      board = { ...baseBoard, questions: many(n).map(id => ({ ...QUESTION, id })), next: many(n), backlog: many(n) }
      const ui = await $.ui.mount(pane(60, 46))
      for (const open of TABS) {
        await openTab(ui, open)
        const text = (await ui.find({ key: 'project-tabs' }))?.text ?? ''
        const labels = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('tab-')).map(b => String(b.props.label))
        const cells = [...text].length + 2 * (TABS.length - 1) // the gaps beside each bar
        expect([open, labels.length, cells <= 42, text.replace(/\s+/g, '')]).toEqual([open, 2, true, `Questions·${n}│Todo·${n}│Backlog·${n}`])
      }
      await ui.unmount()
    }
  })

  // Owner, 2026-12-02: a list row under the pointer is grey, as in Claude Code's own lists; its text stays bright.
  test('a row is grey as a whole, and its text button has the swapped colours and no hotkey', async () => {
    const el = { Box: 'Box', Text: 'Text', Button: 'Button' }
    const spec = projectPanel(el as never, iconSet('plain'), { questions: [], todo: [{ text: 'Ship A', kind: 'current' }], backlog: [], tab: 'todo', width: 50, selected: 0, onTab: () => () => {}, onStart: () => () => {}, onExplain: () => () => {}, onExplainAll: () => {}, onAnswer: () => {}, selectedTodo: null, onToBacklog: () => {} })
    const drawn = JSON.stringify(spec.area)
    expect(drawn).toContain(`"hover":${JSON.stringify({ scope: 'todo-r0', backgroundColor: HOVER })}`)
    expect(drawn).toContain(`"label":"Ship A","plain":true},"hover":${JSON.stringify({ color: HOVER, backgroundColor: BRIGHT })}`)
    expect(drawn).toContain('"hotkey":"1"')
  })

  // T-20261202-522b, seen 2026-12-03 at 44 rows: one row short, the block hid the selected question 1 and showed 2 and 3.
  test('a short block shows only the rows that fit, the selected one always among them, and how many more', async () => {
    const el = { Box: 'Box', Text: 'Text', Button: 'Button' }
    const questions = ['One?', 'Two?', 'Three?', 'Four?'].map((text, i) => ({ id: `D-20261203-000${i}`, text, isDefault: false }))
    const rowsOf = (height: number | undefined, selected: number) => {
      const spec = projectPanel(el as never, iconSet('plain'), { questions, todo: [], backlog: [], tab: 'questions', width: 50, height, selected, onTab: () => () => {}, onStart: () => () => {}, onExplain: () => () => {}, onExplainAll: () => {}, onAnswer: () => {}, selectedTodo: null, onToBacklog: () => {} })
      const drawn = JSON.stringify(spec.area)
      return { rows: [0, 1, 2, 3].filter(i => drawn.includes(`"explain-${i}-row"`)), more: /\+(\d+) more/.exec(drawn)?.[1] ?? null }
    }
    expect(rowsOf(undefined, 0)).toEqual({ rows: [0, 1, 2, 3], more: null })
    expect(rowsOf(40, 0)).toEqual({ rows: [0, 1, 2, 3], more: null })
    expect(rowsOf(14, 3)).toEqual({ rows: [0, 1, 2, 3], more: null })
    expect(rowsOf(13, 0)).toEqual({ rows: [0, 1], more: '2' })
    expect(rowsOf(13, 3)).toEqual({ rows: [2, 3], more: '2' })
    expect(rowsOf(11, 0)).toEqual({ rows: [0], more: '3' })
    expect(rowsOf(11, 2)).toEqual({ rows: [2], more: '3' })
  })

  test('a todo key fills and does not send', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A', 'Ship B'], backlog: ['Add C'] }
    const calls = setup(on, 'Also')
    const ui = await $.ui.mount(pane(60))
    await todoTab(ui)
    expect((await ui.find({ key: 'todo-1-key' }))?.props.hotkey).toBe('2')
    await ui.press({ key: 'todo-1-key' })
    expect(calls).toEqual([])
    await ui.press({ key: 'todo-1-key' })
    await openTab(ui, 'backlog')
    await ui.press({ key: 'todo-0' })
    expect(calls).toEqual([['fill', '\nStart this item: Ship B', 'append'], ['fill', '\nStart this item: Add C', 'append']])
    await ui.unmount()
  })

  test('e and a act on Questions only', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    await openTab(ui, 'questions')
    expect((await ui.findAll({ type: 'Button' })).map(b => b.props.hotkey)).toEqual(expect.arrayContaining(['e', 'a']))
    for (const tab of ['todo', 'backlog'] as const) {
      await openTab(ui, tab)
      const hotkeys = (await ui.findAll({ type: 'Button' })).map(b => b.props.hotkey)
      expect([tab, hotkeys.includes('e'), hotkeys.includes('a')]).toEqual([tab, false, false])
    }
    await ui.unmount()
  })

  test('Todo is the current item, then the next ones; Backlog is its own list; nine at most, and how many more', async ($, on) => {
    const many = (c: string, n: number) => Array.from({ length: n }, (_, i) => `${c}${i + 1}`)
    board = { ...baseBoard, next: many('n', 3), backlog: many('b', 12) }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    const labels = async () => (await ui.findAll({ type: 'Button' })).filter(b => /^todo-\d+$/.test(String(b.key))).map(b => String(b.props.label).trim())
    const kinds = async () => (await ui.findAll({ type: 'Text', text: /current|next|backlog/ })).map(t => t.text.replace(/^\S+ /, '')).filter(t => /^(current|next|backlog)$/.test(t))
    await todoTab(ui)
    expect([await labels(), await kinds()]).toEqual([many('n', 3), ['current', 'next', 'next']])
    await openTab(ui, 'backlog')
    expect([await labels(), await kinds()]).toEqual([many('b', 9), many('', 9).map(() => 'backlog')])
    expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toBe('+3 more')
    await ui.unmount()
  })

  test('an empty Todo or Backlog is one dim line, and the footer stays', async ($, on) => {
    board = { ...baseBoard, questions: [] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    for (const [tab, words, footer] of [['todo', /No todo items$/, /1-9 select, again to start/], ['backlog', /No backlog items$/, /1-9 move one to Todo/]] as const) {
      await openTab(ui, tab)
      expect((await ui.find({ type: 'Text', text: words }))?.props.dimColor).toBe(true)
      expect(await ui.find({ type: 'Text', text: footer })).toBeDefined()
    }
    await ui.unmount()
  })

  test('a short block keeps its header and draws on each tab, at any pane height', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'], backlog: ['Add B'] }
    setup(on)
    for (const rows of [8, 12, 14, 20, 24, 30, 40]) {
      const again = await $.ui.mount(pane(rows))
      expect([rows, (await again.find({ type: 'Text', text: /PROJECT/ })) !== undefined]).toEqual([rows, true])
      for (const tab of TABS) {
        await openTab(again, tab)
        expect([rows, tab, (await again.find({ type: 'Text', text: /PROJECT/ })) !== undefined]).toEqual([rows, tab, true])
      }
      await again.unmount()
    }
  })
})
