import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { OPTIONS, START } from './slack-harness'
import { countThreads, elapsed } from '../src/model/presence'
import { facts } from '../src/features/session-facts'
import { iconSet } from '../src/ui/icons'
import { ACCENT, AMBER, BRIGHT, CORAL, GREEN, MUTED, ORANGE, STEEL, VIOLET } from '../src/ui/palette'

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
type RowOptions = { link: 'off' | 'up' | 'standby'; columns?: number; surface?: 'terminal' | 'desktop' }

async function rowOf($: Parameters<Parameters<typeof test>[1]>[0], on: On, world: World, { link, columns = 100, surface = 'terminal' }: RowOptions) {
  const clock = mock.clock(on)
  const seen = session(on, world)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: '' } }) as never)
  on('prompt.fill', (_, e) => {
    filled.push((e as { text: string }).text)
    return { isFilled: true } as never
  })
  if (link !== 'off') await $.session.start(START)
  if (link === 'standby') await $.command.run({ command: 'shark-presence', args: 'standby', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as never)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await settle(clock)
  const ui = await $.ui.mount(pane(columns, surface))
  const texts = (await ui.findAll({ type: 'Text' })) as { text: string; props: { color?: string; dimColor?: boolean } }[]
  const button = await ui.find({ key: 'presence-toggle' })
  const press = async () => {
    await ui.press({ key: 'presence-toggle' })
    await settle(clock)
  }
  const label = texts.find(t => t.text.includes('presence'))?.text ?? ''
  const second = await ui.find({ key: 'presence-second' })
  const body = await ui.find({ key: 'presence-body' })
  const bodyKeys = (body?.children ?? []).map(c => (c as { props?: { key?: string } }).props?.key)
  const part = (re: RegExp) => texts.filter(t => re.test(t.text)).at(-1)
  return { label, second, bodyKeys, filled, part, texts: texts.map(t => t.text), button: button?.props as { hotkey?: string; label?: string } | undefined, press, toasts, unmount: () => ui.unmount(), ...seen }
}

const NEAR = (ms: number) => new Date(Date.now() - ms).toISOString()
const away2h = (counts: Partial<typeof COUNTS>) => JSON.stringify({ on: true, since: NEAR(2 * 3_600_000 + 14 * 60_000 + 5_000), counts: { ...COUNTS, ...counts } })
const PERSON = '\u{f007}'
const MOON = '\u{f186}'
const SIGNAL = '\u{f012}'

const NARROW = { away: away2h({ allow: 4, deny: 1, escalate: 2, queued: 3 }), threads: null }

for (const surface of ['terminal', 'desktop'] as const) {
  describe(`the presence row on the ${surface}`, () => {
    test('R1 here: person icon, the word here muted, hint p: away', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, { link: 'off', columns: 100, surface })
      expect(row.label).toBe(`${PERSON} presence `)
      expect(row.part(/^here$/)?.props.color).toBe(STEEL)
      expect(row.texts).not.toContain('away')
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'away' })
    })

    test('R1 away: moon icon, elapsed time amber, the four words in their colours, no zero words, hint p: here', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 4, deny: 1, 'hard-deny': 1, escalate: 2, queued: 3 }), threads: null }, { link: 'off', columns: 100, surface })
      expect(row.label).toBe(`${MOON} presence `)
      expect(row.part(/^away 2h 14m$/)?.props.color).toBe(AMBER)
      expect(row.part(/^4 allowed$/)?.props.color).toBe(GREEN)
      expect(row.part(/^2 denied$/)?.props.color).toBe(CORAL)
      expect(row.part(/^2 escalated$/)?.props.color).toBe(VIOLET)
      expect(row.part(/^3 waiting for you$/)?.props.color).toBe(BRIGHT)
      expect(row.part(/^ · $/)?.props).toMatchObject({ color: MUTED, dimColor: true })
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'here' })
    })

    test('R1 a zero count is left out', async ($, on) => {
      const one = await rowOf($, on, { away: away2h({ allow: 1 }), threads: null }, { link: 'off', columns: 100, surface })
      expect(one.texts.join('')).toContain(' · 1 allowed')
      expect(one.texts.join('|')).not.toMatch(/denied|escalated|for you/)
    })

    test('R1 no count shows when all are zero', async ($, on) => {
      const none = await rowOf($, on, { away: away2h({}), threads: null }, { link: 'off', columns: 100, surface })
      expect(none.texts.join('|')).not.toMatch(/allowed|denied|escalated|for you/)
    })

    test('R1 standby: signal icon, standby orange, requests of this repository, then the judge words of this session', UP, async ($, on) => {
      const items = [request('triaged-wait'), request('triaged-wait'), request('working'), request('working', '/other'), request('approved'), { id: 'e1', status: 'open' }]
      const row = await rowOf($, on, { away: OFF, threads: JSON.stringify(items) }, { link: 'standby', columns: 100, surface })
      expect(row.label).toBe(`${SIGNAL} presence `)
      expect(row.part(/^standby$/)?.props.color).toBe(ORANGE)
      expect(row.part(/^2 waiting for approval$/)?.props.color).toBe(STEEL)
      expect(row.part(/^1 in progress$/)?.props.color).toBe(ACCENT)
      expect(row.button).toMatchObject({ hotkey: 'p', label: 'here' })
    })

    test('R1 standby with no requests says no team requests, muted', UP, async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: '[]' }, { link: 'standby', columns: 100, surface })
      expect(row.part(/^no team requests$/)?.props.color).toBe(MUTED)
    })

    test('R1 a state word of standby does not show while the session is not standby, though Slack is up', UP, async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: '[]' }, { link: 'up', columns: 100, surface })
      expect(row.texts).not.toContain('standby')
      expect(row.runs.some(r => r.includes('threads.mjs'))).toBe(false)
    })

    test('P4 the row is the first of the block, above tools', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, { link: 'off', columns: 100, surface })
      const at = (word: string) => row.texts.findIndex(t => t.includes(word))
      expect(at('presence')).toBeGreaterThan(-1)
      expect([at('presence'), at('tools'), at('gate'), at('changed')].every((n, i, all) => n > (all[i - 1] ?? -1))).toBe(true)
    })

    test('R1 a failed read shows counts not read, muted, and no error text', UP, async ($, on) => {
      const row = await rowOf($, on, { away: null, threads: null }, { link: 'standby', columns: 100, surface })
      expect(row.part(/^counts not read$/)?.props.color).toBe(MUTED)
      expect(row.texts.join('|')).not.toMatch(/error|Error|boom/)
      const reads = row.runs.filter(r => r.includes('threads.mjs')).length
      expect(reads).toBeGreaterThan(0)
      expect(row.logs.filter(l => l.includes('presence threads not read'))).toHaveLength(reads)
    })

    test('R2 a wide pane has one line', async ($, on) => {
      const row = await rowOf($, on, NARROW, { link: 'off', columns: 100, surface })
      expect(row.second).toBeUndefined()
      expect(row.texts.join('')).toContain(' · 4 allowed')
    })

    test('R2 a narrow pane continues the words on a second line in the same column as the state word', async ($, on) => {
      const row = await rowOf($, on, NARROW, { link: 'off', columns: 50, surface })
      expect(row.second?.text).toBe('1 denied · 2 escalated')
      expect(row.bodyKeys).toEqual(['presence-first', 'presence-second'])
      expect(row.part(/^away 2h 14m$/)).toBeDefined()
    })

    test('R2 a tiny pane drops the hint and cuts the second line from the right at whole words', async ($, on) => {
      const row = await rowOf($, on, NARROW, { link: 'off', columns: 24, surface })
      expect(row.part(/^away 2h 14m$/)).toBeDefined()
      expect(row.button).toBeUndefined()
      expect('4 allowed · 1 denied · 2 escalated · 3 waiting for you').toContain(row.second?.text ?? '')
    })

    test('R4 p writes the command into the prompt box and runs no kit call', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, { link: 'off', columns: 100, surface })
      const before = row.runs.length
      await row.press()
      expect(row.filled).toEqual(['/shark-presence away'])
      expect(row.runs.slice(before).filter(r => r.includes('away.mjs on') || r.includes('away.mjs off'))).toHaveLength(0)
    })

    test('R4 p on an away row writes the off command', async ($, on) => {
      const row = await rowOf($, on, { away: away2h({ allow: 1 }), threads: null }, { link: 'off', columns: 100, surface })
      await row.press()
      expect(row.filled).toEqual(['/shark-presence off'])
      expect(row.runs.filter(r => r.includes('away.mjs off'))).toHaveLength(0)
    })

    test('R4 p on a standby row writes the off command', UP, async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: '[]' }, { link: 'standby', columns: 100, surface })
      await row.press()
      expect(row.filled).toEqual(['/shark-presence off'])
    })

    test('R4 the command ends a preview and the real row shows again', async ($, on) => {
      const row = await rowOf($, on, { away: OFF, threads: null }, { link: 'off', columns: 100, surface })
      await $.command.run({ command: 'shark-preview', args: 'presence 3', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as never)
      await $.command.run({ command: 'shark-presence', args: 'away', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as never)
      expect(facts.presencePreview).toBe(null)
      expect(row.runs.some(r => r.includes('away.mjs on'))).toBe(true)
      await row.unmount()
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
    await $.command.run({ command: 'shark-presence', args: 'standby', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 } } as never)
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

  test('the store is not read while this session is not standby', async ($, on) => {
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
