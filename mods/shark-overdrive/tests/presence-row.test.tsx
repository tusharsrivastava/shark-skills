import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { OPTIONS, START } from './slack-harness'
import { countThreads, elapsed } from '../src/model/presence'
import { iconSet } from '../src/ui/icons'
import { ACCENT, AMBER, CORAL, GREEN, MUTED, STEEL } from '../src/ui/palette'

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

/** Ends a turn so that the board refreshes, mounts the pane, and gives the texts of the presence row. */
async function rowOf($: Parameters<Parameters<typeof test>[1]>[0], on: On, world: World, link: 'off' | 'up', columns = 100, surface: 'terminal' | 'desktop' = 'terminal') {
  const clock = mock.clock(on)
  const seen = session(on, world)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  if (link === 'up') await $.session.start(START)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await settle(clock)
  const ui = await $.ui.mount(pane(columns, surface))
  const texts = (await ui.findAll({ type: 'Text' })) as { text: string; props: { color?: string; dimColor?: boolean } }[]
  const button = await ui.find({ key: 'presence-toggle' })
  const press = async () => {
    await ui.press({ key: 'presence-toggle' })
    await settle(clock)
  }
  const pressTwice = async () => {
    await Promise.all([ui.press({ key: 'presence-toggle' }), ui.press({ key: 'presence-toggle' })])
    await settle(clock)
  }
  const left = texts.find(t => t.text.includes('presence'))?.text ?? ''
  const part = (re: RegExp) => texts.find(t => re.test(t.text))
  return { left, part, texts: texts.map(t => t.text), button: button?.props as { hotkey?: string; label?: string } | undefined, press, pressTwice, toasts, unmount: () => ui.unmount(), ...seen }
}

const NEAR = (ms: number) => new Date(Date.now() - ms).toISOString()
const away2h = (counts: Partial<typeof COUNTS>) => JSON.stringify({ on: true, since: NEAR(2 * 3_600_000 + 14 * 60_000 + 5_000), counts: { ...COUNTS, ...counts } })
const PERSON = '\u{f007}'
const MOON = '\u{f186}'
const SIGNAL = '\u{f012}'

for (const surface of ['terminal', 'desktop'] as const) {
  describe(`the presence row on the ${surface}`, () => {
    test('D1 here: person icon, three parts with the active one lit, hint p: away', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, 'off', 100, surface)
      expect(row.left).toBe(`${PERSON} presence ● here  ○ away  ○ standby`)
      expect(row.part(/^● here$/)?.props.color).toBe(ACCENT)
      expect(row.part(/^○ away$/)?.props.color).toBe(MUTED)
      expect(row.part(/^○ standby$/)?.props.color).toBe(MUTED)
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'away' })
    })

    test('D2 away: moon icon, lit away part with the elapsed time, marks without zeros, hint p: here', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 4, deny: 1, 'hard-deny': 1, escalate: 2, queued: 3 }), threads: null }, 'off', 100, surface)
      expect(row.left).toMatch(new RegExp(`^${MOON} presence ○ here  ● away 2h 14m  ○ standby$`))
      expect(row.part(/^● away 2h 14m$/)?.props.color).toBe(AMBER)
      expect(row.part(/^✓4$/)?.props.color).toBe(GREEN)
      expect(row.part(/^✗2$/)?.props.color).toBe(CORAL)
      expect(row.part(/^↑2$/)?.props.color).toBe(AMBER)
      expect(row.part(/^⏸3$/)?.props.color).toBe(AMBER)
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'here' })
    })

    test('D2 a zero mark is left out', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 1 }), threads: null }, 'off', 100, surface)
      expect(row.texts.join('|')).toContain('✓1')
      expect(row.texts.join('|')).not.toMatch(/✗|↑|⏸/)
    })

    test('D2 no marks show when all are zero', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({}), threads: null }, 'off', 100, surface)
      expect(row.texts.join('|')).not.toMatch(/[✓✗↑⏸]/)
    })

    test('D3 standby: antenna icon, lit standby part, waiting and working marks of this repository', UP, async ($, on) => {
      const items = [request('triaged-wait'), request('triaged-wait'), request('working'), request('working', '/other'), request('approved'), { id: 'e1', status: 'open' }]
      const row = await rowOf($, on, { away: OFF, threads: JSON.stringify(items) }, 'up', 100, surface)
      expect(row.left).toBe(`${SIGNAL} presence ○ here  ○ away  ● standby`)
      expect(row.part(/^● standby$/)?.props.color).toBe(ACCENT)
      expect(row.part(/^◷2 waiting$/)?.props.color).toBe(STEEL)
      expect(row.part(/^▶1 working$/)?.props.color).toBe(ACCENT)
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'away' })
    })

    test('D3 standby with away on: the away marks follow and the hint says here', UP, async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 2 }), threads: JSON.stringify([request('working')]) }, 'up', 100, surface)
      expect(row.left).toContain('● standby')
      expect(row.left).toContain('● away 2h 14m')
      const marks = row.texts.filter(t => /^(◷|▶|✓)/.test(t))
      expect(marks).toEqual(['◷0 waiting', '▶1 working', '✓2'])
      expect(row.button).toMatchObject({ label: 'here' })
    })

    test('P4 the row is the first of the block, above tools', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, 'off', 100, surface)
      const at = (word: string) => row.texts.findIndex(t => t.includes(word))
      expect(at('presence')).toBeGreaterThan(-1)
      expect([at('presence'), at('tools'), at('gate'), at('changed')].every((n, i, all) => n > (all[i - 1] ?? -1))).toBe(true)
    })

    test('D8 a failed kit read shows the row without marks, no error text, and logs one line for each read', UP, async ($, on) => {
      const row = await rowOf($, on, { away: null, threads: null }, 'up', 100, surface)
      expect(row.left).toBe(`${SIGNAL} presence ○ here  ○ away  ● standby`)
      expect(row.texts.join('|')).not.toMatch(/error|Error|[◷▶✓✗]/)
      const reads = row.runs.filter(r => r.includes('threads.mjs')).length
      expect(reads).toBeGreaterThan(0)
      expect(row.logs.filter(l => l.includes('presence threads not read'))).toHaveLength(reads)
    })

    const NARROW = { away: away2h({ allow: 4, deny: 1, escalate: 2, queued: 3 }), threads: null }

    test('D6 a wide pane shows the marks', async ($, on) => {
      const row = await rowOf($, on, NARROW, 'off', 100, surface)
      expect(row.texts).toContain('✓4')
    })

    test('D6 a narrow pane cuts the marks and the hint first and keeps the switch', async ($, on) => {
      const row = await rowOf($, on, NARROW, 'off', 50, surface)
      expect(row.texts.some(t => /^[✓✗↑⏸]/.test(t))).toBe(false)
      expect(row.left).toContain('○ standby')
      expect(row.button).toBeUndefined()
    })

    test('D6 a tiny pane cuts the dim parts; the lit part stays', async ($, on) => {
      const row = await rowOf($, on, NARROW, 'off', 24, surface)
      expect(row.left).toContain('● away 2h 14m')
      expect(row.left).not.toContain('standby')
      expect(row.button).toBeUndefined()
    })

    test('D4 p turns away on through the kit, once for two presses, and refreshes the board', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, 'off', 100, surface)
      const reads = () => row.runs.filter(r => r.includes('away.mjs status')).length
      const before = reads()
      await row.pressTwice()
      expect(row.runs.filter(r => r.includes('away.mjs on'))).toHaveLength(1)
      expect(reads()).toBeGreaterThan(before)
    })

    test('D4 p turns away off through the kit and shows the digest as a toast', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 1 }), threads: null }, 'off', 100, surface)
      await row.press()
      expect(row.runs.filter(r => r.includes('away.mjs off'))).toHaveLength(1)
      expect(row.toasts).toHaveLength(1)
    })
  })
}

describe('the presence model', () => {
  const NOW = Date.parse('2026-12-10T12:00:00Z')
  test('D2 elapsed is minutes, hours and minutes, or days and hours', () => {
    const cases: [string, string][] = [
      ['2026-12-10T11:46:00Z', '14m'],
      ['2026-12-10T09:46:00Z', '2h 14m'],
      ['2026-12-09T09:00:00Z', '1d 3h'],
      ['2026-12-10T12:00:30Z', '0m'],
      ['not a time', ''],
    ]
    expect(cases.map(([since]) => elapsed(since, NOW))).toEqual(cases.map(([, text]) => text))
  })

  test('D5 the plain icon set has plain glyphs for the three presence icons', () => {
    expect([iconSet('plain').presence, iconSet('plain').presenceAway, iconSet('plain').presenceStandby]).toEqual(['◉', '☾', '⌁'])
  })
})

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
