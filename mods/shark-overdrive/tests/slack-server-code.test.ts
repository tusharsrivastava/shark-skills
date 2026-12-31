import { describe, expect, mock, test } from 'claude-code/testing'
import { SERVER_OLD } from '../src/kit/slack-code'
import { OPTIONS, START } from './slack-harness'

type On = Parameters<Parameters<typeof test>[1]>[1]
type Mod = Parameters<Parameters<typeof test>[1]>[0]
const ROOT = '/plug'
const BUILD = ['node', `${ROOT}/channel/code-watch.mjs`, 'build']
const ON = { options: OPTIONS }
const ran = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: exitCode === 0 ? '' : 'boom', isStdoutTruncated: false, isStderrTruncated: false } })

/**
 * Fakes the session store, the plugin root and `code-watch.mjs build` (one answer for each run; null fails).
 * `started` puts the build of an earlier copy in the store: a copy after a reload, which gets no `session.start`.
 */
function world(on: On, builds: (string | null)[], started?: string | null) {
  const state: Record<string, unknown> = started === undefined ? {} : { 'slack-server': { shape: 'slack-server-1', value: { build: started } } }
  mock.clock(on)
  const seen = { builds: 0, toasts: [] as string[], logs: [] as string[] }
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: ROOT } }) as never)
  on('process.run', (_, e) => {
    if (e.argv.join(' ') !== BUILD.join(' ')) return ran(1) as never
    const build = builds[seen.builds++] ?? null
    return (build === null ? ran(1) : ran(0, `${build}\n`)) as never
  })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.exists', () => ({ value: false }))
  on('fs.read', () => ({ value: '' }))
  on('fs.write', () => ({ value: undefined }) as never)
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('ui.panes', () => ({ value: [] }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('session.waitUntil', () => ({ value: undefined }) as never)
  on('mcp.call', () => ({ value: { isError: false, content: [{ type: 'text', text: '{}' }] } }) as never)
  on('ui.toast', (_, e) => { seen.toasts.push((e as { text: string }).text); return { value: undefined } as never })
  on('ui.log', (_, e) => { seen.logs.push((e as { text: string }).text); return { value: undefined } as never })
  return seen
}

declare function setTimeout(fn: () => void, ms: number): number

/** Ends a main-session turn, then lets the background check of the mod settle. */
async function turnEnd($: Mod) {
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  for (let i = 0; i < 10; i++) await new Promise<void>(resolve => setTimeout(resolve, 5))
}
const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'

describe('D-20261215-c8f0 a notice when the Slack channel server runs old code', () => {
  test('B1 the same build at the session start and at the turn end gives no notice', ON, async ($, on) => {
    const seen = world(on, [A, A])
    await $.session.start(START)
    await turnEnd($)
    expect([seen.builds, seen.toasts]).toEqual([2, []])
  })

  test('B2 a new build gives one notice to start a new session, and only one time for each copy', ON, async ($, on) => {
    const seen = world(on, [A, B, B])
    await $.session.start(START)
    await turnEnd($)
    await turnEnd($)
    expect([seen.builds, seen.toasts]).toEqual([2, [SERVER_OLD]])
    expect(SERVER_OLD).toContain('Start a new Claude Code session')
  })

  test('B3 a copy after a reload compares its build with the build that the first copy kept', ON, async ($, on) => {
    const seen = world(on, [B], A)
    await turnEnd($)
    expect(seen.toasts).toEqual([SERVER_OLD])
  })

  test('B4 a copy after a reload with no kept build gives no notice', ON, async ($, on) => {
    const seen = world(on, [B])
    await turnEnd($)
    expect(seen.toasts).toEqual([])
  })

  test('B5 a failed build at the session start keeps no build, so the turn end gives no notice', ON, async ($, on) => {
    const seen = world(on, [null, B])
    await $.session.start(START)
    await turnEnd($)
    expect(seen.toasts).toEqual([])
  })

  test('B6 a failed build at the turn end gives no notice and a debug line', ON, async ($, on) => {
    const seen = world(on, [A, null])
    await $.session.start(START)
    await turnEnd($)
    expect(seen.toasts).toEqual([])
    expect(seen.logs.filter(line => line.includes('channel build not read'))).toHaveLength(1)
  })

  test('B7 with the Slack setting off, the mod reads no build', { options: { ...OPTIONS, slack: false } }, async ($, on) => {
    const seen = world(on, [A, B])
    await $.session.start(START)
    await turnEnd($)
    expect([seen.builds, seen.toasts]).toEqual([0, []])
  })
})
