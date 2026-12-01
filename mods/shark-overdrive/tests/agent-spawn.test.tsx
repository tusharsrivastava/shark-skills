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
})
