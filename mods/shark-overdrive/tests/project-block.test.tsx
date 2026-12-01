import type { On } from 'claude-code'
import { describe, expect, test, type Mounted } from 'claude-code/testing'

// Owner request 2026-12-01: the PROJECT block has two tabs, Questions and Todo (the handoff Next, then the Backlog).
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
const todoTab = async (ui: Mounted<'terminal', 'Pane'>) => {
  if (await ui.find({ key: 'tab-todo' })) await ui.press({ key: 'tab-todo' })
}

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

  test('w switches the tabs and the count stays', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'], backlog: ['Add B', 'Add C'] }
    setup(on)
    const ui = await $.ui.mount(pane(60, 46))
    const strip = async () => (await ui.find({ key: 'project-tabs' }))?.text.replace(/\s+/g, ' ').trim()
    expect((await ui.find({ type: 'Text', text: /PROJECT/ }))?.text).toContain('1 open')
    expect(await strip()).toBe('Questions · 1 Todo · 3')
    const todo = await ui.find({ key: 'tab-todo' })
    expect([todo?.props.hotkey, todo?.props.label]).toEqual(['w', 'Todo · 3'])
    await ui.press({ key: 'tab-todo' })
    expect((await ui.find({ type: 'Text', text: /PROJECT/ }))?.text).toContain('1 open')
    expect(await strip()).toBe('Questions · 1 Todo · 3')
    const questions = await ui.find({ key: 'tab-questions' })
    expect([questions?.props.hotkey, questions?.props.label]).toEqual(['w', 'Questions · 1'])
    expect(await ui.find({ key: 'tab-todo' })).toBeUndefined()
    await ui.press({ key: 'tab-questions' })
    expect(await ui.find({ key: 'explain-0' })).toBeDefined()
    await ui.unmount()
  })

  test('the tabs fit the width at 46 columns on both tabs, and an empty list says 0', async ($, on) => {
    board = { ...baseBoard, questions: [] }
    setup(on)
    const ui = await $.ui.mount(pane(60, 46))
    for (const open of ['questions', 'todo']) {
      const strip = await ui.find({ key: 'project-tabs' })
      const other = open === 'todo' ? 'tab-questions' : 'tab-todo'
      const label = String((await ui.find({ key: other }))?.props.label)
      const cells = [...(strip?.text.replace(label, `w: ${label}`) ?? '')].length + 1
      expect([open, cells <= 42, strip?.text.replace(/\s+/g, ' ').trim()]).toEqual([open, true, 'Questions · 0 Todo · 0'])
      await ui.press({ key: other })
    }
    await ui.unmount()
  })

  test('a todo key fills and does not send', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'], backlog: ['Add B'] }
    const calls = setup(on, 'Also')
    const ui = await $.ui.mount(pane(60))
    await todoTab(ui)
    expect((await ui.find({ key: 'todo-1' }))?.props.hotkey).toBe('2')
    await ui.press({ key: 'todo-1' })
    expect(calls).toEqual([['fill', '\nStart this item: Add B', 'append']])
    await ui.unmount()
  })

  test('e and a act on Questions only', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    expect((await ui.findAll({ type: 'Button' })).map(b => b.props.hotkey)).toEqual(expect.arrayContaining(['e', 'a']))
    await todoTab(ui)
    const hotkeys = (await ui.findAll({ type: 'Button' })).map(b => b.props.hotkey)
    expect([hotkeys.includes('e'), hotkeys.includes('a')]).toEqual([false, false])
    await ui.unmount()
  })

  test('Todo lists Next, then Backlog, nine at most, and says how many more', async ($, on) => {
    board = { ...baseBoard, next: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'], backlog: ['b1', 'b2', 'b3', 'b4', 'b5'] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    await todoTab(ui)
    const labels = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('todo-')).map(b => String(b.props.label).trim())
    expect(labels).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'b1', 'b2'].map(t => expect.stringContaining(t)))
    expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toBe('+3 more')
    expect((await ui.find({ key: 'tab-questions' }))?.props.label).toBe('Questions · 1')
    expect((await ui.find({ key: 'project-tabs' }))?.text).toContain('Todo · 12')
    expect((await ui.findAll({ type: 'Text', text: /next|backlog/ })).map(t => t.text.replace(/^\S+ /, '')).filter(t => /^(next|backlog)$/.test(t))).toEqual(['next', 'next', 'next', 'next', 'next', 'next', 'next', 'backlog', 'backlog'])
    await ui.unmount()
  })

  test('an empty Todo is one dim line, and the footer stays', async ($, on) => {
    board = { ...baseBoard, questions: [] }
    setup(on)
    const ui = await $.ui.mount(pane(60))
    await todoTab(ui)
    expect((await ui.find({ type: 'Text', text: /Nothing is planned/ }))?.props.dimColor).toBe(true)
    expect(await ui.find({ type: 'Text', text: /1-9 start one/ })).toBeDefined()
    await ui.unmount()
  })

  test('a short block keeps its header and draws on both tabs, at any pane height', async ($, on) => {
    board = { ...baseBoard, next: ['Ship A'], backlog: ['Add B'] }
    setup(on)
    for (const rows of [8, 12, 14, 20, 24, 30, 40]) {
      const again = await $.ui.mount(pane(rows))
      expect([rows, (await again.find({ type: 'Text', text: /PROJECT/ })) !== undefined]).toEqual([rows, true])
      await todoTab(again)
      expect([rows, (await again.find({ type: 'Text', text: /PROJECT/ })) !== undefined]).toEqual([rows, true])
      await again.unmount()
    }
  })
})
