import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const
const INPUT = { subagentType: 'shark:code-writer', description: 'x', prompt: 'x' } as never

/** Answers what the pane needs beneath the mod; `beneath` is the hook under the mod's own `agent.spawn`. Returns the last status line text. */
const setup = (on: On, beneath: () => object) => {
  mock.clock(on)
  const drawn = { text: '' }
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, percent: 5 }, rateLimits: [] } }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('agent.spawn', beneath as never)
  on('agent.report', () => ({ text: '' }))
  on('skill.prompt', () => ({ text: '' }))
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    drawn.text = String(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>ok</Text>
  })
  return drawn
}

// Review round 1, lane 5 F1: a spawn that a hook beneath refuses starts no agent and has no report, so no lane counts it.
describe('an agent spawn and the status line', () => {
  test('a spawn that a hook beneath refuses leaves no lane counted', async ($, on) => {
    const drawn = setup(on, () => ({ deny: 'policy: no agents here' }))
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    await $.agent.spawn(INPUT).catch(() => undefined)
    await (await $.ui.mount({ ...STATUS })).unmount()
    expect(drawn.text).not.toContain('orchestrated')
  })

  test('a spawn that starts counts as one lane', async ($, on) => {
    const drawn = setup(on, () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    await $.agent.spawn(INPUT).catch(() => undefined)
    await (await $.ui.mount({ ...STATUS })).unmount()
    expect(drawn.text).toContain('1 lane')
  })

  // Review round 2, lane 4 Q1: a report that is raised before the spawn answer comes back must still end its lane.
  test('a report that comes before the spawn answer leaves no lane counted', async ($, on) => {
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => { release = resolve })
    const drawn = setup(on, async () => {
      await held
      return { model: 'claude-opus-5-5', agentId: 'a1' }
    })
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    const spawning = $.agent.spawn(INPUT).catch(() => undefined)
    await $.agent.report({ agentId: 'a1', subagentType: 'shark:code-writer', status: 'failed', text: '' } as never)
    release()
    await spawning
    await (await $.ui.mount({ ...STATUS })).unmount()
    expect(drawn.text).not.toContain('1 lane')
  })

  // Owner request 2026-12-01: the `.catch` of the observer must not call `next` a second time.
  test('a hook beneath that throws is called once, and the error reaches the caller', async ($, on) => {
    let calls = 0
    setup(on, () => {
      calls += 1
      throw new Error('spawn failed')
    })
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    const error = await $.agent.spawn(INPUT).then(() => undefined, (e: unknown) => e)
    expect(calls).toBe(1)
    expect(error).toBeDefined()
  })

  test('a failure of the mod before next lets the agent start, once', async ($, on) => {
    let calls = 0
    setup(on, () => {
      calls += 1
      return { model: 'claude-opus-5-5', agentId: 'a1' }
    })
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    const started = await $.agent.spawn({ subagentType: undefined, description: 'x', prompt: 'x' } as never)
    expect(calls).toBe(1)
    expect(started).toMatchObject({ agentId: 'a1' })
  })

  test('a spawn that throws leaves no lane counted', async ($, on) => {
    const drawn = setup(on, () => {
      throw new Error('spawn failed')
    })
    await $.skill.prompt({ skill: 'shark:operator', text: '' } as never)
    await $.agent.spawn(INPUT).catch(() => undefined)
    await (await $.ui.mount({ ...STATUS })).unmount()
    expect(drawn.text).not.toContain('orchestrated')
  })

  // Seen 2026-12-02: the pane said 1 min for an agent of 50 min that had resumed (D-20261201-6fba).
  test('an agent that resumed goes on in its row', async ($, on) => {
    mock.clock(on)
    on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }) as never)
    on('agent.report', () => ({ text: '' }))
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    const input = { subagentType: 'shark:lead-engineer', description: 'merge', prompt: 'x' }
    let rows: { id?: string; status: string }[] = []
    on('state.set', (_, e, next) => {
      if (e.key === 'lanes') rows = (e.value as { value: typeof rows }).value
      return next(e)
    })
    await $.agent.spawn(input as never)
    expect(rows.map(r => [r.id, r.status])).toEqual([['a1', 'running']])
    await $.agent.report({ agentId: 'a1', subagentType: 'shark:lead-engineer', status: 'completed', text: '' } as never)
    await $.agent.spawn({ ...input, resume: { agentId: 'a1' } } as never)
    expect(rows.map(r => [r.id, r.status])).toEqual([['a1', 'running']])
  })
})
