import { away, say, type Fake } from './away-harness'
import type { TestBody } from 'claude-code/testing'

/** What the Slack tests share: the away fakes, a fake `shark-slack` server behind `$.mcp.call`, and a fake model for triage. */
type On = Parameters<TestBody>[1]
type Answer = Record<string, unknown> | ((args: Record<string, unknown>) => Record<string, unknown> | { isError: true; error: string })

export const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
export const OPTIONS = { slack: true, slackOwner: 'U9', slackChannels: 'C1=/w,dm=/w', slackAllow: 'U8', slackApprovers: 'U1,U2' }
export const REQUEST = { id: 'R-1', text: 'the export button gives 500 on empty lists', channel: 'C1', thread: '1.1', state: 'triaged-wait', triage: { kind: 'bug', estimate: '<1h', reason: 'a 500 on a list' }, approver: 'U1', notes: 'keep the API' }

export const triaged = (kind: string, extra: Record<string, unknown> = {}) => ({
  isAnswered: true as const,
  text: JSON.stringify({ kind, related: true, safe: true, estimate: '<1h', reason: `it is a ${kind}`, ...extra }),
})

export type World = Fake & { calls: { tool: string; args: Record<string, unknown> }[]; written: { path: string; data: string }[]; decisions: string[][]; server: Record<string, Answer> }

/**
 * Fakes the away kit, the judge and triage model, the channel server and the files beneath the mod.
 * `model` answers each triage call; the judge answers `allow` unless `judge` says other.
 */
export function slackWorld(on: On, model: (prompt: string, n: number) => ReturnType<typeof triaged> | { isAnswered: false; reason: string }, isOn = false, judge = say('allow', 'ok')): World {
  const fake = away(on, n => {
    const system = world.systems[n - 1] ?? ''
    return system.includes('triage') ? (model(world.prompts[n - 1] ?? '', n) as never) : judge
  }, isOn)
  const world = fake as World
  world.calls = []
  world.written = []
  world.decisions = []
  world.server = { request: { request: REQUEST }, triaged: {}, reply: { ts: '9.9' }, escalate: { escalation: 'E-1' }, grant: { granted: false }, post: { channel: 'D1', ts: '3.3' }, alert: { posted: true }, done: {} }
  on('mcp.call', (_, e) => {
    const args = e.args as Record<string, unknown>
    world.calls.push({ tool: e.tool, args })
    const answer = world.server[e.tool]
    const value = typeof answer === 'function' ? answer(args) : (answer ?? {})
    const isError = 'isError' in value
    return { value: { isError, content: [{ type: 'text', text: JSON.stringify(isError ? { error: (value as { error: string }).error, message: 'x' } : value) }] } } as never
  })
  on('fs.write', (_, e) => {
    world.written.push({ path: e.path, data: e.text })
    return { value: undefined } as never
  })
  return world
}

type Triaging = (prompt: string, n: number) => ReturnType<typeof triaged> | { isAnswered: false; reason: string }

/**
 * A plain stand-in for the engine `$` that the channel code needs, for the tests of `planChannelPrompt`:
 * the test's own `$` has no `mcp` and no `ui.log`.
 */
export function fakeEngine(model: Triaging, awayOn = false) {
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const runs: string[][] = []
  const decisions: string[][] = []
  const prompts: string[] = []
  const systems: string[] = []
  const models: string[] = []
  const server: Record<string, Answer> = { request: { request: REQUEST }, triaged: {}, reply: { ts: '9.9' } }
  const state = { away: awayOn }
  const ran = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
  const $ = {
    env: { get: async () => '/h' },
    fs: { list: async () => [{ name: 'shark' }], exists: async () => true, read: async () => '/kit' },
    process: {
      hookEnv: async () => ({}),
      run: async (argv: string[]) => {
        runs.push(argv.slice(1))
        if (argv[1]?.endsWith('decisions.mjs')) decisions.push(argv.slice(2))
        if (argv[2] === 'status') return ran(JSON.stringify(state.away ? { on: true, since: '2026-12-10T20:00:00.000Z', counts: {} } : { on: false, counts: {} }))
        if (argv[2] === 'on') state.away = true
        return ran('{}')
      },
    },
    session: { root: async () => '/w', id: async () => 's1' },
    ui: { log: () => undefined, invalidate: () => undefined },
    mcp: {
      call: async (_server: string, tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args })
        const answer = server[tool]
        const value = typeof answer === 'function' ? answer(args) : (answer ?? {})
        return { isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] }
      },
    },
    model: {
      complete: async (request: { model: string; system: string; prompt: string }) => {
        models.push(request.model)
        systems.push(request.system)
        prompts.push(request.prompt)
        return model(request.prompt, prompts.length)
      },
    },
  }
  return { $: $ as never, calls, runs, decisions, prompts, systems, models, server, state }
}

export const postTag =(body: string, attrs = 'kind="post" request="R-1" channel="C1" user="U5" thread="1.1"') => `<channel source="shark-slack" ${attrs}>\n${body}\n</channel>`
export const channelOrigin = { kind: 'channel', server: 'shark-slack' } as const
