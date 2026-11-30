import { describe, expect, mock, test } from 'claude-code/testing'

// Seen 2026-11-30: after /compact the status line still showed "ctx 80%". The engine leaves `context.percent` out from
// a compaction (or /clear) until the next response; the old value is then not true any more.
const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const
const MESSAGE = { role: 'user' as const, text: 'the summary', toolUses: [] }

describe('the context fill', () => {
  test('a compaction empties it until the next response gives a new one', async ($, on) => {
    let percent: number | undefined = 80
    let shown = ''
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, ...(percent === undefined ? {} : { percent }) }, rateLimits: [] } }))
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('ui.render', { component: 'StatusLine' }, ($, e) => {
      shown = String(e.props.text)
      const { Text } = $.ui.resolve(e)
      return <Text>ok</Text>
    })
    const look = async () => {
      const ui = await $.ui.mount({ ...STATUS })
      await ui.unmount()
      return /(\d+)%/.exec(shown)?.[1]
    }
    expect(await look()).toBe('80')
    percent = undefined
    expect(await look()).toBe(undefined)
    expect(shown).toContain('ctx')
    percent = 9
    expect(await look()).toBe('9')
  })

  test('a failed read keeps the last value', async ($, on) => {
    let fails = false
    let shown = ''
    on('session.usage', () => {
      if (fails) throw new Error('no ledger')
      return { value: { startedAt: 0, context: { window: 1_000_000, percent: 42 }, rateLimits: [] } }
    })
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('ui.render', { component: 'StatusLine' }, ($, e) => {
      shown = String(e.props.text)
      const { Text } = $.ui.resolve(e)
      return <Text>ok</Text>
    })
    const look = async () => {
      const ui = await $.ui.mount({ ...STATUS })
      await ui.unmount()
      return /(\d+)%/.exec(shown)?.[1]
    }
    expect(await look()).toBe('42')
    fails = true
    expect(await look()).toBe('42')
  })

  test('a status line on the screen draws again after a compaction', async ($, on) => {
    const clock = mock.clock(on)
    let percent: number | undefined = 80
    let shown = ''
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, ...(percent === undefined ? {} : { percent }) }, rateLimits: [] } }))
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('session.compact', () => ({ messages: [MESSAGE] }))
    on('ui.render', { component: 'StatusLine' }, ($, e) => {
      shown = String(e.props.text)
      const { Text } = $.ui.resolve(e)
      return <Text>ok</Text>
    })
    const ui = await $.ui.mount({ ...STATUS })
    expect(shown).toContain('80%')
    await $.session.compact({ trigger: 'manual', messages: [MESSAGE] })
    percent = undefined // the engine replaces the conversation after the hooks
    await clock.advance(1000)
    expect(shown).not.toContain('80%')
    await ui.unmount()
  })
})
