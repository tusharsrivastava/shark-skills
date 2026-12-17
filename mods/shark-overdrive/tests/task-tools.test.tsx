import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

// D-20261216-56cc: a started Backlog item stayed in Backlog until close. The model gets typed task tools, and the pane
// starts an item with its id; both run the kit's tasks.mjs, the one writer of the task store.
const TASKS = '/kit/skills/handoff/scripts/tasks.mjs'
const ITEMS = { next: [], queue: [], backlog: [{ id: 'T-20261216-aaaa', text: 'Add C', started: false }] }
const BOARD = { questions: [], next: [], queue: 0, backlog: ['Add C'], items: ITEMS, handoffPath: 'HANDOFF.md', branch: 'next', changed: 0 }

const setup = (on: On, answer: (argv: string[]) => { exitCode: number; stdout: string; stderr: string } = () => ({ exitCode: 0, stdout: 'T-20261216-aaaa\n', stderr: '' }), board: object = BOARD) => {
  const runs: string[][] = []
  const calls: unknown[][] = []
  const state: Record<string, unknown> = { board: { shape: 'board-1', value: board } }
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('.md') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.panes', () => ({ value: [] }) as never)
  on('ui.log', () => ({ value: undefined }))
  on('prompt.read', () => ({ value: { text: '', attachments: [] } }) as never)
  on('prompt.fill', (_, e) => { calls.push(['fill', e.text]); return { isFilled: true } as never })
  on('process.run', (_, e) => {
    if (e.argv[1] === TASKS) runs.push([...e.argv.slice(2), (e as { init?: { cwd?: string } }).init?.cwd ?? ''])
    const a = e.argv[1] === TASKS ? answer(e.argv.slice(2)) : { exitCode: 0, stdout: '{}', stderr: '' }
    return { value: { ...a, isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  return { runs, calls }
}

const tool = ($: { tool: { call: (e: never) => Promise<unknown> } }, name: string, input: Record<string, unknown>) =>
  $.tool.call({ tool: `mcp__shark-overdrive__${name}`, ...input } as never).then(r => JSON.stringify(r), e => String(e))

describe('the task tools', () => {
  test('task_start runs tasks.mjs start with the id in the session root', async ($, on) => {
    const { runs } = setup(on)
    expect(await tool($, 'task_start', { id: 'T-20261216-aaaa' })).toContain('T-20261216-aaaa')
    expect(runs).toEqual([['start', 'T-20261216-aaaa', '/w']])
  })

  test('task_close passes the reason and the commit; task_stop the reason; task_list the open items as JSON', async ($, on) => {
    const { runs } = setup(on)
    await tool($, 'task_close', { id: 'T-1', reason: 'built', commit: 'abc1234' })
    await tool($, 'task_stop', { id: 'T-1', reason: 'paused' })
    await tool($, 'task_list', {})
    expect(runs).toEqual([
      ['close', 'T-1', '--reason', 'built', '--commit', 'abc1234', '/w'],
      ['stop', 'T-1', '--reason', 'paused', '/w'],
      ['list', '--open', '--json', '/w'],
    ])
  })

  test('a refused write comes back as a deny with the kit message; a missing id runs nothing', async ($, on) => {
    const { runs } = setup(on, () => ({ exitCode: 2, stdout: '', stderr: 'tasks: T-9 is already closed\n' }))
    expect(await tool($, 'task_start', { id: 'T-9' })).toContain('T-9 is already closed')
    expect(await tool($, 'task_close', { reason: 'x' })).toContain('needs an id')
    expect(runs.length).toBe(1)
  })
})

const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
  surface: 'terminal',
} as const
const settle = async (done: () => boolean) => { for (let i = 0; i < 50 && !done(); i += 1) await Promise.resolve() }

// Owner, 2026-12-17 (D-20261217-a477): a click on a Backlog row moves the item to Todo; a first click on a Todo row selects it and a second click starts it; k moves the
// selected Todo item back to the Backlog. A pane button gets no mouse button, so right-click is not possible.
describe('the pane moves and starts an item', () => {
  test('a Backlog row with an id moves the item to Todo and fills nothing', async ($, on) => {
    const { runs, calls } = setup(on)
    const ui = await $.ui.mount(PANE)
    if (await ui.find({ key: 'tab-backlog' })) await ui.press({ key: 'tab-backlog' })
    await ui.press({ key: 'todo-0' })
    await settle(() => runs.length > 0)
    expect(runs[0]).toEqual(['move', 'T-20261216-aaaa', '--list', 'next', '/w'])
    expect(calls).toEqual([])
    await ui.unmount()
  })

  test('the first press on a Todo row selects it and fills nothing, so k reaches the board; the second press starts it', async ($, on) => {
    const items = { next: [{ id: 'T-1', text: 'Ship A', started: false }, { id: 'T-2', text: 'Ship B', started: false }], queue: [], backlog: [] }
    const { runs, calls } = setup(on, undefined, { ...BOARD, items })
    const ui = await $.ui.mount(PANE)
    if (await ui.find({ key: 'tab-todo' })) await ui.press({ key: 'tab-todo' })
    expect(await ui.find({ key: 'to-backlog' })).toBeFalsy()
    await ui.press({ key: 'todo-1' })
    await settle(() => false)
    expect([runs, calls]).toEqual([[], []])
    expect((await ui.find({ key: 'todo-1-key' }))?.props.label).toBe('▸')
    expect((await ui.find({ key: 'to-backlog' }))?.props.hotkey).toBe('k')
    await ui.press({ key: 'todo-1' })
    await settle(() => calls.length > 0)
    expect(runs).toEqual([['start', 'T-2', '/w']])
    expect(calls).toEqual([['fill', 'Start item T-2: Ship B']])
    await ui.unmount()
  })

  test('a selection ends after 3 s: the mark goes, k is gone, and the next press selects again', async ($, on) => {
    const clock = mock.clock(on)
    const items = { next: [{ id: 'T-1', text: 'Ship A', started: false }], queue: [], backlog: [] }
    const { runs, calls } = setup(on, undefined, { ...BOARD, items })
    const ui = await $.ui.mount(PANE)
    if (await ui.find({ key: 'tab-todo' })) await ui.press({ key: 'tab-todo' })
    await ui.press({ key: 'todo-0' })
    await clock.advance(2_900)
    expect((await ui.find({ key: 'todo-0-key' }))?.props.label).toBe('▸')
    await clock.advance(200)
    expect((await ui.find({ key: 'todo-0-key' }))?.props.label).toBe(' ')
    expect(await ui.find({ key: 'to-backlog' })).toBeFalsy()
    await ui.press({ key: 'todo-0' })
    await settle(() => false)
    expect([runs, calls]).toEqual([[], []])
    expect((await ui.find({ key: 'todo-0-key' }))?.props.label).toBe('▸')
    await ui.unmount()
  })

  test('k on a selected item moves it to the Backlog; a started item is stopped first', async ($, on) => {
    const items = { next: [{ id: 'T-1', text: 'Ship A', started: false }, { id: 'T-2', text: 'Ship B', started: true }], queue: [], backlog: [] }
    const { runs, calls } = setup(on, undefined, { ...BOARD, items })
    const ui = await $.ui.mount(PANE)
    if (await ui.find({ key: 'tab-todo' })) await ui.press({ key: 'tab-todo' })
    await ui.press({ key: 'todo-0-key' })
    await ui.press({ key: 'to-backlog' })
    await settle(() => runs.length > 0)
    await ui.press({ key: 'todo-1-key' })
    await ui.press({ key: 'to-backlog' })
    await settle(() => runs.length > 2)
    expect(runs).toEqual([['move', 'T-1', '--list', 'backlog', '/w'], ['stop', 'T-2', '--reason', 'moved to the Backlog from the board', '/w'], ['move', 'T-2', '--list', 'backlog', '/w']])
    expect(calls).toEqual([])
    await ui.unmount()
  })
})
