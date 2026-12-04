import { describe, expect, test } from 'claude-code/testing'

const STATUS = { plugin: 'shark-overdrive', component: 'StatusLine', requestId: 'status-line', props: { text: null, isManaged: false, isWorking: false, maxRows: 1, columns: 180 }, surface: 'terminal' } as const
const usage = (percent: number, usd: number) => ({ value: { startedAt: 0, context: { window: 1_000_000, percent }, cost: { usd }, rateLimits: [] } })

describe('the status line when a read of the session fails', () => {
  test('keeps the context fill, the cost and the model that it had', async ($, on) => {
    let fails = false
    let shown = ''
    on('session.usage', () => {
      if (fails) throw new Error('no ledger')
      return usage(42, 1.5)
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
      return shown
    }
    const before = await look()
    expect(before).toContain('42%')
    expect(before).toContain('$1.50')
    expect(before).toContain('Opus')
    fails = true
    expect(await look()).toBe(before)
  })

  test('a failed model read keeps the model but takes the new context fill', async ($, on) => {
    let fails = false
    let shown = ''
    let percent = 42
    on('session.usage', () => usage(percent, 1.5))
    on('session.model', () => {
      if (fails) throw new Error('no model')
      return { value: 'claude-opus-5-5' }
    })
    on('ui.render', { component: 'StatusLine' }, ($, e) => {
      shown = String(e.props.text)
      const { Text } = $.ui.resolve(e)
      return <Text>ok</Text>
    })
    const look = async () => {
      const ui = await $.ui.mount({ ...STATUS })
      await ui.unmount()
      return shown
    }
    expect(await look()).toContain('Opus')
    fails = true
    percent = 60
    const after = await look()
    expect(after).toContain('Opus')
    expect(after).toContain('60%')
  })
})
