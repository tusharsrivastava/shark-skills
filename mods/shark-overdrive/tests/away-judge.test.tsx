import { describe, expect, test } from 'claude-code/testing'
import { away, CONTEXT, say, SCRATCH_RM } from './away-harness'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const PREFIX = 'Away mode is on: '

describe('away mode judge', () => {
  test('B7 judge allow runs call with reason context', async ($, on) => {
    const fake = away(on, () => say('allow', 'The folder is scratch space.'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    const done = await $.tool.run({ ...SCRATCH_RM, tool_use_id: fake.runIds[0] ?? '' })
    expect(done.context).toEqual([`${PREFIX}the judge allowed this call: The folder is scratch space.`])
    expect(fake.entries).toHaveLength(1)
    expect(fake.entries[0]).toMatchObject({ verdict: 'allow', by: 'judge', queued: false, tool: 'Bash', period: '2026-12-10T20:00:00.000Z' })
    expect(String(fake.entries[0]?.reason)).toMatch(/^Away mode is on: /)
      })

  test('B28 judge default model is opus', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    expect(fake.models).toEqual(['opus'])
  })

  test('B8 judge deny gives reason', async ($, on) => {
    const fake = away(on, () => say('deny', 'Use /tmp/scratch instead.'))
    await $.session.start(START)
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.isError).toBe(true)
    expect(done.text).toContain(`${PREFIX}the judge denied this call: Use /tmp/scratch instead.`)
    expect(fake.entries[0]).toMatchObject({ verdict: 'deny', queued: false, by: 'judge' })
  })

  test('the log entry has the kit contract shape: input as text cut to 2000 characters', async ($, on) => {
    const fake = away(on, () => say('deny', 'no'))
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: `echo ${'a'.repeat(3000)}` })
    const entry = fake.entries[0] ?? {}
    expect(Object.keys(entry).sort()).toEqual(['at', 'by', 'input', 'period', 'queued', 'reason', 'tool', 'verdict'])
    expect(typeof entry.input).toBe('string')
    expect(String(entry.input)).toHaveLength(2000)
  })

  test('B9 judge prompt holds places and loop messages', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'))
    fake.messages.main = ['m1', 'm2', 'm3'].map(text => ({ role: 'user', text, toolUses: [] }))
    await $.session.start(START)
    await $.tool.call({ tool: 'Write', file_path: '/tmp/scratch/a.txt', content: 'x' })
    const prompt = fake.prompts[0] ?? ''
    expect(prompt).toContain('the owner allows these while away')
    for (const part of ['Write', '/tmp/scratch/a.txt', ...CONTEXT.places, ...CONTEXT.allow, CONTEXT.ownerRules, CONTEXT.invariants, 'm1', 'm2', 'm3']) expect(prompt).toContain(part)
    expect(fake.asked).toEqual([undefined])
  })

  test('B10 subagent call judged with its own messages', async ($, on) => {
    const fake = away(on, () => say('allow', 'ok'))
    fake.messages.byAgent.a1 = [{ role: 'assistant', text: 'AGENT-A1-SAID', toolUses: [] }]
    fake.messages.main = [{ role: 'user', text: 'MAIN-SAID', toolUses: [] }]
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM, agentId: 'a1' })
    expect(fake.asked).toEqual(['a1'])
    expect(fake.prompts[0]).toContain('AGENT-A1-SAID')
    expect(fake.prompts[0]).not.toContain('MAIN-SAID')
    expect(fake.entries[0]).toMatchObject({ agentId: 'a1' })
  })

  test('B11 reconsider refuses with instruction', async ($, on) => {
    const fake = away(on, () => say('reconsider', 'Why this folder'))
    await $.session.start(START)
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.text).toContain(`${PREFIX}the judge needs more: Why this folder. Rethink the call (for example use the scratchpad), or state in one sentence why it is needed, then make the same call again.`)
    expect(fake.entries[0]).toMatchObject({ verdict: 'reconsider', queued: false })
  })

  test('B12 second round decides; still unclear queues', async ($, on) => {
    const fake = away(on, n => (n === 1 ? say('reconsider', 'Why this folder') : n === 2 ? say('allow', 'Now clear.') : say('reconsider', 'Still odd')))
    fake.messages.main = [{ role: 'assistant', text: 'It is the build output.', toolUses: [] }]
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    await $.tool.call({ ...SCRATCH_RM })
    const second = await $.tool.run({ ...SCRATCH_RM, tool_use_id: fake.runIds.at(-1) ?? '' })
    expect(second.context).toEqual([`${PREFIX}the judge allowed this call: Now clear.`])
    expect(fake.prompts[1]).toContain('Why this folder')
    expect(fake.prompts[1]).toContain('It is the build output.')

    await $.tool.call({ ...SCRATCH_RM })
    const again = await $.tool.call({ ...SCRATCH_RM })
    expect(again.text).toContain(`${PREFIX}still not clear after one round; queued for the owner.`)
    expect(fake.entries.at(-1)).toMatchObject({ verdict: 'deny', queued: true, by: 'judge' })
  })

  test('B13 changed call is a new round', async ($, on) => {
    const fake = away(on, () => say('reconsider', 'Why'))
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM })
    const other = await $.tool.call({ tool: 'Bash', command: 'rm -rf /tmp/scratch/y' })
    expect(other.text).toContain('the judge needs more')
    expect(fake.entries.map(entry => entry.verdict)).toEqual(['reconsider', 'reconsider'])
    expect(fake.prompts[1]).not.toContain('second round')
  })

  test('B20 away on: core allow is not judged', async ($, on) => {
    const fake = away(on, () => say('deny', 'no'), true, 'allow')
    await $.session.start(START)
    const done = await $.tool.call({ ...SCRATCH_RM })
    expect(done.isError).toBeUndefined()
    expect(fake.prompts).toEqual([])
    expect(fake.entries).toEqual([])
  })

  test('B15 away off: the mod passes the ask on', async ($, on) => {
    const fake = away(on, () => say('deny', 'no'), false)
    await $.session.start(START)
    await $.tool.call({ ...SCRATCH_RM }).catch(() => undefined)
    expect(fake.prompts).toEqual([])
    expect(fake.entries).toEqual([])
  })

  for (const [name, reply] of [
    ['api error', { isAnswered: false, reason: 'api-error' }],
    ['empty reply', { isAnswered: false, reason: 'empty-reply' }],
    ['bad json', { isAnswered: true, text: 'not json' }],
    ['unknown verdict', say('maybe', 'x')],
  ] as const) {
    test(`G5 judge failure denies and queues: ${name}`, async ($, on) => {
      const fake = away(on, () => reply)
      await $.session.start(START)
      const done = await $.tool.call({ ...SCRATCH_RM })
      expect(done.text).toMatch(/Away mode is on: the judge did not answer \(.+\); queued for the owner\.$/)
      expect(fake.entries[0]).toMatchObject({ verdict: 'deny', queued: true, by: 'judge' })
    })
  }
})
