import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

// Owner, 2026-12-04: a press on the ship row says why, so that the person can override a judgement.
const SHIP = { state: 'not-ready', shipped: '0.3.3', next: '0.4.0', factors: [{ id: 'missing', text: 'missing features', count: 2, unjudged: 1 }], firstFactor: { id: 'missing', text: 'missing features', count: 2, unjudged: 1 } }
const board: Record<string, unknown> = { questions: [], next: ['Ship A'], queue: 0, handoffPath: 'HANDOFF.md', branch: 'next', changed: 0, ship: SHIP }
const pane = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
  surface: 'terminal',
} as const

const setup = (on: On) => {
  const calls: unknown[][] = []
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('state.get', (_, e) => ({ value: { value: e.key === 'board' ? { shape: 'board-1', value: board } : undefined, version: 1 } }))
  on('prompt.read', () => ({ value: { text: '', attachments: [] } }) as never)
  on('prompt.fill', (_, e) => { calls.push(['fill', e.text]); return { isFilled: true } as never })
  on('prompt.submit', (_, e) => { calls.push(['submit', e.text]); return { isSubmitted: true } as never })
  return calls
}

describe('the ship row', () => {
  test('a press fills the line that asks why and how to override, and does not send it', async ($, on) => {
    const calls = setup(on)
    const ui = await $.ui.mount(pane)
    expect((await ui.find({ key: 'ship' }))?.props.label).toBe('next 0.4.0')
    await ui.press({ key: 'ship' })
    expect(calls).toEqual([['fill', expect.stringContaining('Explain the ship status (next 0.4.0 · not ready: missing features (2))')]])
    expect(String(calls[0]?.[1])).toContain('how I can override a judgement')
    await ui.unmount()
  })

  test('the state text is part of the button, so that a click on it also presses the row', async ($, on) => {
    setup(on)
    const ui = await $.ui.mount(pane)
    expect((await ui.find({ key: 'ship' }))?.text).toContain('next 0.4.0 · not ready: missing features (2)')
    await ui.unmount()
  })

  test('a workspace shows multi-repo; a press asks for the status of each repository', async ($, on) => {
    board.ship = { state: 'multi-repo', repositories: ['api', 'web'] } as never
    const calls = setup(on)
    const ui = await $.ui.mount(pane)
    expect((await ui.find({ key: 'ship' }))?.props.label).toBe('multi-repo')
    await ui.press({ key: 'ship' })
    expect(String(calls[0]?.[1])).toContain('each repository of this workspace (api, web)')
    await ui.unmount()
  })
})
