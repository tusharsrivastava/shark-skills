import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { OPTIONS, START } from './slack-harness'
import { countThreads } from '../src/model/presence'
import { ACCENT, AMBER, MUTED } from '../src/ui/palette'

// Owner decision D-20261210-4b10: the first row of the SESSION block says here, away or standby.
const pane = (bodyColumns: number, surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'shark-overdrive',
    component: 'Pane',
    requestId: 'shark-board',
    props: { title: 'shark', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
    surface,
  }) as const

const UP = { options: OPTIONS }
const COUNTS = { allow: 0, deny: 0, reconsider: 0, escalate: 0, 'hard-deny': 0, queued: 0 }
const SINCE = '2026-12-10T09:05:00'
const hhmm = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, '0')}:${String(new Date(iso).getMinutes()).padStart(2, '0')}`
const awayAnswer = (counts: Partial<typeof COUNTS>) => JSON.stringify({ on: true, since: SINCE, counts: { ...COUNTS, ...counts } })
const OFF = JSON.stringify({ on: false, counts: COUNTS })
const request = (state: string, repo = '/w') => ({ id: `r-${state}-${repo}`, repo, state })

type World = { away: string | null; threads: string | null }
const empty = { value: { exitCode: 1, stdout: '', stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } }
const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

/** The world of one pane: the kit answers `away status`, the channel answers `threads list`. */
const session = (on: On, world: World) => {
  const logs: string[] = []
  const runs: string[] = []
  const state: Record<string, unknown> = {}
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => {
    state[e.key] = (e as { value: unknown }).value
    return { value: { isSet: true, version: 2 } } as never
  })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') && !e.path.endsWith('.md') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('turn.complete', () => ({ text: '' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.write', () => ({ value: undefined }) as never)
  on('mcp.call', () => ({ value: { isError: false, content: [{ type: 'text', text: '{}' }] } }) as never)
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    runs.push(line)
    if (line.includes('away.mjs status')) return world.away === null ? empty : ok(world.away)
    if (line.includes('threads.mjs list --json')) return world.threads === null ? empty : ok(world.threads)
    return ok('{}')
  })
  return { logs, runs }
}

const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}

/** Ends a turn so that the board refreshes, mounts the pane, and gives the text of the presence row. */
async function rowOf($: Parameters<Parameters<typeof test>[1]>[0], on: On, world: World, link: 'off' | 'up', columns = 100, surface: 'terminal' | 'desktop' = 'terminal') {
  const clock = mock.clock(on)
  const seen = session(on, world)
  if (link === 'up') await $.session.start(START)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await settle(clock)
  const ui = await $.ui.mount(pane(columns, surface))
  const node = await ui.find({ type: 'Text', text: /presence/ })
  const colour = (await ui.find({ type: 'Text', text: /^(here|away|standby)/ }))?.props?.color
  const texts = await ui.findAll?.({ type: 'Text' })
  await ui.unmount()
  return { text: node?.text ?? '', colour, texts: (texts ?? []).map((t: { text: string }) => t.text), ...seen }
}

for (const surface of ['terminal', 'desktop'] as const) {
  describe(`the presence row on the ${surface}`, () => {
    test('P1 Slack not connected and away off: here, dim', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, 'off', 100, surface)
      expect(row.text).toMatch(/presence {2}here$/)
      expect(row.colour).toBe(MUTED)
    })

    test('P2 away on, Slack not connected: since, counts without zeros, queued, amber', async ($, on) => {
      const row = await rowOf($, on, { away: awayAnswer({ allow: 4, deny: 1, 'hard-deny': 1, escalate: 2, queued: 3 }), threads: null }, 'off', 100, surface)
      expect(row.text).toContain(`presence  away since ${hhmm(SINCE)} · 4 allowed · 2 denied · 2 escalated · 3 queued`)
      expect(row.colour).toBe(AMBER)
    })

    test('P2 a zero count is left out', async ($, on) => {
      const row = await rowOf($, on, { away: awayAnswer({ allow: 1 }), threads: null }, 'off', 100, surface)
      expect(row.text).toContain(`away since ${hhmm(SINCE)} · 1 allowed`)
      expect(row.text).not.toMatch(/denied|escalated|queued/)
    })

    test('P3 Slack connected: standby with the waiting and working requests of this repository, accent', UP, async ($, on) => {
      const items = [request('triaged-wait'), request('triaged-wait'), request('working'), request('working', '/other'), request('approved'), { id: 'e1', status: 'open' }]
      const row = await rowOf($, on, { away: OFF, threads: JSON.stringify(items) }, 'up', 100, surface)
      expect(row.text).toMatch(/presence {2}standby · 2 waiting · 1 working$/)
      expect(row.colour).toBe(ACCENT)
    })

    test('P3 Slack connected and away on: the away counts follow after a dot', UP, async ($, on) => {
      const row = await rowOf($, on, { away: awayAnswer({ allow: 2 }), threads: JSON.stringify([request('working')]) }, 'up', 100, surface)
      expect(row.text).toContain(`standby · 0 waiting · 1 working · away since ${hhmm(SINCE)} · 2 allowed`)
    })

    test('P4 the row is the first of the block, above tools', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, 'off', 100, surface)
      const at = (word: string) => row.texts.findIndex(t => t.includes(word))
      expect(at('presence')).toBeGreaterThan(-1)
      expect([at('presence'), at('tools'), at('gate'), at('changed')].every((n, i, all) => n > (all[i - 1] ?? -1))).toBe(true)
    })

    test('P6 a failed kit read shows the row without counts and logs one line for each read', UP, async ($, on) => {
      const row = await rowOf($, on, { away: null, threads: null }, 'up', 100, surface)
      expect(row.text).toMatch(/presence {2}standby$/)
      expect(row.text).not.toMatch(/error|Error/)
      const reads = row.runs.filter(r => r.includes('threads.mjs')).length
      expect(reads).toBeGreaterThan(0)
      expect(row.logs.filter(l => l.includes('presence threads not read'))).toHaveLength(reads)
    })

    test('P7 a narrow pane cuts the row from the right', async ($, on) => {
      const row = await rowOf($, on, { away: awayAnswer({ allow: 4, deny: 1, escalate: 2, queued: 3 }), threads: null }, 'off', 40, surface)
      const shown = row.texts.find(t => t.startsWith('away since')) ?? ''
      expect(shown.endsWith('…')).toBe(true)
      expect(shown.startsWith('away since')).toBe(true)
    })
  })
}

describe('the presence refresh', () => {
  test('P5 a turn end reads the kit and the store again, with no timer of its own', UP, async ($, on) => {
    const clock = mock.clock(on)
    const { runs } = session(on, { away: OFF, threads: '[]' })
    await $.session.start(START)
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await settle(clock)
    const first = runs.filter(r => r.includes('threads.mjs')).length
    expect(first).toBeGreaterThan(0)
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't2', reason: 'answer' } as never)
    await settle(clock)
    const reads = () => runs.filter(r => r.includes('threads.mjs')).length
    expect(reads()).toBe(first + 1)
    await clock.advance(10 * 60_000)
    expect(reads()).toBe(first + 1)
  })

  test('the store is not read while Slack is not connected', async ($, on) => {
    const clock = mock.clock(on)
    const { runs } = session(on, { away: OFF, threads: '[]' })
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await settle(clock)
    expect(runs.some(r => r.includes('threads.mjs'))).toBe(false)
  })

  test('countThreads leaves out the other repositories and the escalations', () => {
    expect(countThreads([request('working'), request('working', '/x'), { id: 'e', status: 'open' } as never], '/w')).toEqual({ waiting: 0, working: 1 })
  })
})
