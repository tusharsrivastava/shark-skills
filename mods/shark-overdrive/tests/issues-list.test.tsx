import { describe, expect, test } from 'claude-code/testing'

// Owner request 2026-11-30: the empty rows of the Health block list the known defects, and a click adds a fix line.
const SEED: Record<string, unknown> = {
  board: { questions: [], next: [], queue: 2, queued: ['No check reads the scripts', 'A slow scan'], handoffPath: 'HANDOFF.md', branch: 'next', changed: 0 },
  grades: {
    repos: [{ name: 'app', path: '/w/app' }],
    byPath: {
      '/w/app': {
        overall: { score: 76, grade: 'C', limitedBy: ['known issues C-'], limitedByNames: ['known issues'] },
        dimensions: [
          { name: 'quality', score: 99, grade: 'A+', reason: '' },
          { name: 'architecture', score: 100, grade: 'A+', reason: '' },
          { name: 'security', score: 100, grade: 'A+', reason: '' },
          { name: 'known issues', score: 70, grade: 'C-', reason: '' },
        ],
        at: 1,
        notVerified: [],
      },
    },
    running: null,
    tab: 'overview',
  },
}
const stored = (key: string) => ({ value: SEED[key] === undefined ? undefined : { shape: `${key}-1`, value: SEED[key] }, version: 1 })
const pane = (bodyRows: number) =>
  ({
    plugin: 'shark-overdrive',
    component: 'Pane',
    requestId: 'shark-board',
    props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} },
    surface: 'terminal',
  }) as const

describe('the known defects in the pane', () => {
  test('a tall block lists the known defects, and a click adds a line after what the box holds', async ($, on) => {
    const filled: unknown[] = []
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => ({ value: stored(e.key) }))
    on('prompt.read', () => ({ value: { text: 'Also', attachments: [] } }) as never)
    on('prompt.fill', (_, e) => { filled.push([e.text, e.mode]); return { isFilled: true } as never })
    const ui = await $.ui.mount(pane(60))
    expect((await ui.find({ type: 'Text', text: /CODE HEALTH/ }))?.text).toContain('C · known issues')
    expect((await ui.find({ type: 'Text', text: /known defects/ }))?.text).toBe('known defects · 2')
    await ui.press({ key: 'fix-issue-1' })
    expect(filled).toEqual([['\nFix this known defect (HANDOFF.md, Queue): A slow scan', 'append']])
    await ui.unmount()
  })

  test('a pane of 24 rows: the last block is one line with its name and state, and no block is cut', async ($, on) => {
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => ({ value: stored(e.key) }))
    const ui = await $.ui.mount(pane(24))
    expect((await ui.find({ type: 'Text', text: /PROJECT/ }))?.text).not.toContain('open')
    expect(await ui.find({ type: 'Text', text: /No open questions/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /known issues +/ })).toBeDefined()
    await ui.unmount()
  })

  test('a short block lists none', async ($, on) => {
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => ({ value: stored(e.key) }))
    const ui = await $.ui.mount(pane(30))
    expect((await ui.find({ type: 'Text', text: /CODE HEALTH/ }))?.text).toContain('C · known issues')
    expect(await ui.find({ type: 'Text', text: /known defects/ })).toBeUndefined()
    await ui.unmount()
  })
})
