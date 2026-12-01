import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { oldestRunning, sessionLook } from '../hooks/session-state'
import type { Lane } from '../types'

// D-20261201-f25b: with only background agents at work the pane said "idle" and "READY".
const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const
const NOTHING = { working: false, needsYou: null, agents: 0, oldest: null, now: 0 }
const MIN = 60_000

describe('the state of the session', () => {
  test('a turn, background agents, a prompt for the person, nothing', async () => {
    expect(sessionLook(NOTHING)).toEqual({ kind: 'idle', text: 'idle', word: 'READY' })
    expect(sessionLook({ ...NOTHING, working: true, agents: 2 })).toEqual({ kind: 'working', text: 'working', word: 'WORKS' })
    expect(sessionLook({ ...NOTHING, agents: 1, oldest: 0, now: 24 * MIN })).toEqual({ kind: 'background', text: '1 agent in background · 24 min', word: 'BACKGROUND' })
    expect(sessionLook({ ...NOTHING, agents: 7, oldest: 0, now: 65 * MIN }).text).toBe('7 agents in background · 1 h 5 min')
    expect(sessionLook({ ...NOTHING, agents: 2, oldest: 0, now: 20_000 }).text).toBe('2 agents in background · 20 s')
    expect(sessionLook({ ...NOTHING, agents: 2 }).text).toBe('2 agents in background')
    expect(sessionLook({ ...NOTHING, working: true, needsYou: 'permission prompt' })).toEqual({ kind: 'needs', text: 'needs you: permission prompt', word: 'NEEDS YOU' })
  })

  test('the age is of the oldest agent that runs: a lane that a lost report left running does not count', async () => {
    const lane = (startedAt: number, status: Lane['status']): Lane => ({ type: 'shark:code-writer', goal: 'x', startedAt, status })
    expect(oldestRunning([lane(5, 'running'), lane(9, 'completed'), lane(7, 'running')], 2)).toBe(5)
    expect(oldestRunning([lane(5, 'running'), lane(7, 'running')], 1)).toBe(7)
    expect(oldestRunning([], 1)).toBe(null)
  })
})

describe('the pane', () => {
  const setup = (on: On, agents: { status: string }[] | null) => {
    mock.clock(on)
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('session.state', (_, e) => ({ status: e.status }))
    on('state.get', () => ({ value: { value: undefined, version: 1 } }))
    on('agent.list', () => {
      if (agents === null) throw new Error('no list')
      return { value: agents.map((a, i) => ({ id: `a${i}`, description: 'x', type: 'shark:code-writer', ...a })) } as never
    })
  }
  const drawn = async ($: Engine) => {
    const ui = await $.ui.mount(PANE)
    const texts = [(await ui.find({ type: 'Text', text: /SESSION/ }))?.text ?? '', (await ui.find({ type: 'Text', text: /^ (READY|WORKS|BACKGROUND|NEEDS YOU)$/ }))?.text ?? '']
    await ui.unmount()
    return texts
  }

  test('counts the agents that run, wait or start, and not the ended ones', async ($, on) => {
    setup(on, [{ status: 'running' }, { status: 'waiting' }, { status: 'pending' }, { status: 'completed' }, { status: 'idle' }, { status: 'killed' }])
    const [title, word] = await drawn($)
    expect(title).toContain('3 agents in background')
    expect(word).toBe(' BACKGROUND')
  })

  test('no agent: READY', async ($, on) => {
    setup(on, [])
    expect((await drawn($))[1]).toBe(' READY')
  })

  test('a list that fails reads as none', async ($, on) => {
    setup(on, null)
    expect((await drawn($))[1]).toBe(' READY')
  })

  test('a prompt that waits for the person shows its reason, and its end clears it', async ($, on) => {
    setup(on, [])
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    const [title, word] = await drawn($)
    expect(title).toContain('needs you: permission prompt')
    expect(word).toBe(' NEEDS YOU')
    await $.session.state({ status: 'idle' })
    expect((await drawn($))[1]).toBe(' READY')
  })
})
