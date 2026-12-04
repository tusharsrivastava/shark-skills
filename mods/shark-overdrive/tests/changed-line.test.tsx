import { describe, expect, test } from 'claude-code/testing'

// Owner request 2026-12-01: "1 file", not "1 files".
const board = (changed: number) => ({ questions: [], next: [], queue: 0, handoffPath: null, branch: 'next', changed })
const pane = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
  surface: 'terminal',
} as const

describe('the changed line of the Session block', () => {
  test('one file is written in the singular', async ($, on) => {
    let count = 0
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => ({ value: { value: e.key === 'board' ? { shape: 'board-1', value: board(count) } : undefined, version: 1 } }) as never)
    for (const [changed, shown] of [[1, '1 file'], [2, '2 files']] as const) {
      count = changed
      const ui = await $.ui.mount(pane)
      const text = (await ui.find({ type: 'Text', text: /changed/ }))?.text ?? ''
      expect([changed, text.match(/\d+ files?/)?.[0]]).toEqual([changed, shown])
      await ui.unmount()
    }
  })

  test('no changed file shows "-" (owner, 2026-12-02)', async ($, on) => {
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('state.get', (_, e) => ({ value: { value: e.key === 'board' ? { shape: 'board-1', value: board(0) } : undefined, version: 1 } }) as never)
    const ui = await $.ui.mount(pane)
    const text = (await ui.find({ type: 'Text', text: /changed/ }))?.text ?? ''
    expect(text).toMatch(/changed\s+-(\s|$)/)
    expect(text).not.toContain('none')
    await ui.unmount()
  })
})
