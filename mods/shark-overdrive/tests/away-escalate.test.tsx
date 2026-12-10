import { describe, expect, test } from 'claude-code/testing'
import { away, say, SCRATCH_RM } from './away-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const PREFIX = 'Away mode is on: '
const NO_ROUTING = `${PREFIX}the judge says the owner must decide, and nobody can be asked; queued for the owner.`

describe('away mode escalation and owner grant, default hooks (no Slack)', () => {
  test('B11 second round still unclear keeps the queued deny when no Slack routing', async ($, on) => {
    const fake = away(on, () => say('reconsider', 'Odd'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.text).toContain(`${PREFIX}still not clear after one round; queued for the owner.`)
    expect(fake.entries.at(-1)).toMatchObject({ verdict: 'deny', queued: true })
  })

  test('B11 judge escalate verdict without Slack routing is a queued deny', async ($, on) => {
    const fake = away(on, () => say('escalate', 'A human must decide.'))
    await $.session.start(START)
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.isError).toBe(true)
    expect(done.text).toContain(NO_ROUTING)
    expect(fake.entries[0]).toMatchObject({ verdict: 'deny', queued: true, by: 'judge' })
  })

  test('B11 judge system prompt offers the escalate verdict', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    expect(fake.systems[0]).toContain('escalate')
  })

  test('B15 without an owner grant the call is judged as new', async ($, on) => {
    const fake = away(on, () => say('deny', 'no'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    expect(fake.prompts).toHaveLength(1)
    expect(fake.entries[0]).toMatchObject({ verdict: 'deny', by: 'judge' })
  })

  test('B17 a call that the core denies is not judged, so no grant can lift it', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'), true, 'deny')
    await $.session.start(START)
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.isError).toBe(true)
    expect(fake.prompts).toEqual([])
    expect(fake.entries).toEqual([])
  })
})
