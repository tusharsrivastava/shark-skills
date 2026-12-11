import { registerRoute } from '../src/features/slack/route'
import { away } from '../src/features/session-facts'
import { slackConfig } from '../src/kit/slack-state'
import { slackLink } from '../src/kit/slack'
import { fakeEngine, OPTIONS, REQUEST } from './slack-harness'

/** What the route tests share: the hooks of `registerRoute` behind a fake registrar, and a fake `$` with the channel server, the kit and the model beneath it. */
type Hook = (...args: never[]) => unknown
type Reply = { isAnswered: true; text: string } | { isAnswered: false; reason: string }

export type RouteSetup = {
  /** The presence: `away`, `standby` or `here`. */
  presence?: 'away' | 'standby' | 'here'
  /** The requests in work by id. */
  requests?: string[]
  /** The answer of the route call. */
  model?: Reply
  /** False turns the `slack` setting off. */
  slack?: boolean
  /** The error that the channel server gives to each call (`daemon-down`), if any. */
  serverError?: string
}

export const route = (name: string, request = '') => ({ isAnswered: true as const, text: JSON.stringify({ route: name, request }) })
export const SINCE_AWAY = '2026-12-10T20:00:00.000Z'
export const SINCE_STANDBY = '2026-12-12T08:00:00.000Z'

const COMPOSER = { kind: 'composer' } as const
const SLACK = { kind: 'channel', server: 'plugin:shark-overdrive:shark-slack' } as const
export const origins = { composer: COMPOSER, slack: SLACK }
export const tagged = (attrs: string) => `<channel source="shark-slack" ${attrs}>\nhello\n</channel>`

/** Sets up the facts, the hooks and the fake `$`. Call `world.close()` at the end of the test. */
export function routeWorld(setup: RouteSetup = {}) {
  const presence = setup.presence ?? 'standby'
  away.on = presence === 'away'
  away.standby = presence === 'standby'
  away.standbySince = SINCE_STANDBY
  slackConfig.value = { ...OPTIONS, slack: setup.slack ?? true, slackParallel: 1, slackTriageSkills: '', judgeModel: 'opus' }
  const fake = fakeEngine(() => ({ isAnswered: false, reason: 'unused' }), presence === 'away')
  fake.server.request = args => ({ request: { ...REQUEST, id: String(args.id), thread: `t-${String(args.id)}`, channel: `C-${String(args.id)}` } })
  fake.server.post = { channel: 'D1', ts: '3.3' }
  const modelCalls: Record<string, unknown>[] = []
  const pending: Promise<unknown>[] = []
  const hooks: Record<string, Hook> = {}
  const filters: Record<string, { tool?: RegExp }> = {}
  const state = { value: { shape: 'slack-2', value: { requests: setup.requests ?? [], agents: {}, questions: {} } }, version: 1 }
  const base = fake.$ as unknown as Record<string, Record<string, unknown>>
  const $ = {
    ...base,
    mcp: setup.serverError === undefined ? base.mcp : { call: async () => { throw new Error(setup.serverError) } },
    state: { get: async () => state, set: async () => ({ isSet: true, version: 2 }) },
    session: { ...base.session, waitUntil: (work: Promise<unknown>) => void pending.push(work) },
    model: {
      complete: async (request: Record<string, unknown>) => {
        modelCalls.push(request)
        return setup.model ?? route('none')
      },
    },
  } as never
  const on = ((name: string, ...rest: unknown[]) => {
    hooks[name] = rest[rest.length - 1] as Hook
    if (rest.length > 1) filters[name] = rest[0] as { tool?: RegExp }
    return { catch: () => undefined }
  }) as never
  registerRoute(on)
  const call = (name: string, event: object, result: unknown) => (hooks[name] as (...a: unknown[]) => Promise<unknown>)($, event, async () => result)

  return {
    ...fake,
    modelCalls,
    /** The calls to the channel server, without the `request` reads. */
    sends: () => fake.calls.filter(entry => entry.tool !== 'request'),
    submitDropped: (event: { origin: { kind: string; server?: string }; text: string }) => (hooks['prompt.submit'] as (...a: unknown[]) => Promise<unknown>)($, event, async () => ({ drop: 'held' })),
    /** Changes the presence, as `/shark-presence` does in the middle of a turn. */
    setPresence: (next: 'away' | 'standby' | 'here') => {
      away.on = next === 'away'
      away.standby = next === 'standby'
    },
    submit: (event: { origin: { kind: string; server?: string }; text: string; turnId?: string }) => call('prompt.submit', event, {}),
    toolRun: (tool: string, agentId?: string, result: object = {}) => (filters['tool.run']?.tool?.test(tool) === false ? undefined : call('tool.run', { tool, agentId }, result)),
    /** Ends a turn and waits for the route work that it started. */
    async complete(event: { answer?: string; reason?: string; agentId?: string } = {}) {
      await call('turn.complete', { answer: 'Done: the fix is in.', reason: 'answer', turnId: 't', ...event }, { text: '' })
      await Promise.all(pending.splice(0))
    },
    close: () => {
      away.on = false
      away.standby = false
      away.standbySince = ''
      slackConfig.value = null
      slackLink.state = 'off'
    },
  }
}
