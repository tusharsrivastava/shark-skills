import { describe, expect, test } from 'claude-code/testing'
import { slackLink } from '../src/kit/slack'
import { origins, route, routeWorld, SINCE_AWAY, SINCE_STANDBY, tagged, type RouteSetup } from './route-harness'

const THREAD_TAG = tagged('kind="reply" request="R-1" channel="C1" thread="T1"')
const DM_TAG = tagged('kind="reply" channel="D1" thread="T2"')
const SUMMARY_ANSWER = 'Long report.\n\n**Summary:** all done\n\n**Action items:**\n- ship it'

/** Runs the body with a route world and closes it, so that no presence fact leaks into another test. */
async function inWorld(setup: RouteSetup, body: (world: ReturnType<typeof routeWorld>) => Promise<void>) {
  const world = routeWorld(setup)
  try {
    await body(world)
  } finally {
    world.close()
  }
}

const fromTerminal = (world: ReturnType<typeof routeWorld>) => world.submit({ origin: origins.composer, text: 'do it' })
const fromThread = (world: ReturnType<typeof routeWorld>, text = THREAD_TAG) => world.submit({ origin: origins.slack, text })

describe('the guards of the route', () => {
  test('route: slack off sends nothing', () =>
    inWorld({ slack: false, presence: 'standby' }, async world => {
      await fromThread(world)
      await world.complete()
      expect([world.sends(), world.modelCalls]).toEqual([[], []])
    }))

  test('route: presence here sends nothing', () =>
    inWorld({ presence: 'here' }, async world => {
      await fromThread(world)
      await world.complete()
      expect([world.sends(), world.modelCalls]).toEqual([[], []])
    }))

  test('route: a subagent turn sends nothing', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      await world.complete({ agentId: 'agent-1' })
      expect([world.sends(), world.modelCalls]).toEqual([[], []])
      await world.complete()
      expect(world.sends()).toHaveLength(1)
    }))

  test('route: an aborted, refused or failed turn sends nothing', () =>
    inWorld({ presence: 'standby' }, async world => {
      for (const reason of ['aborted', 'refusal', 'error']) {
        await fromThread(world)
        await world.complete({ reason })
      }
      expect([world.sends(), world.modelCalls]).toEqual([[], []])
    }))

  test('route: a turn that called done, reply, post or escalate sends nothing', () =>
    inWorld({ presence: 'standby' }, async world => {
      for (const name of ['done', 'reply', 'post', 'escalate']) {
        await fromThread(world)
        await world.toolRun(`mcp__plugin_shark-overdrive_shark-slack__${name}`)
        await world.complete()
      }
      expect(world.sends()).toEqual([])
    }))

  test('route: a send of a subagent or a failed send does not count as sent', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      await world.toolRun('mcp__plugin_shark-overdrive_shark-slack__done', 'agent-1')
      await world.toolRun('mcp__plugin_shark-overdrive_shark-slack__reply', undefined, { isError: true })
      await world.toolRun('mcp__plugin_shark-overdrive_shark-slack__request')
      await world.complete()
      expect(world.sends()).toHaveLength(1)
    }))

  test('route: an empty answer sends nothing', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      await world.complete({ answer: '  \n ' })
      expect([world.sends(), world.modelCalls]).toEqual([[], []])
    }))

  test('route: a failed model call sends nothing and logs the cause', () =>
    inWorld({ presence: 'standby', model: { isAnswered: false, reason: 'timeout' } }, async world => {
      await fromTerminal(world)
      await world.complete()
      expect(world.sends()).toEqual([])
      expect(world.logs).toContain('shark-overdrive: route not decided: the model did not answer')
    }))

  test('route: a bad answer of the model sends nothing and logs the cause', () =>
    inWorld({ presence: 'standby', model: { isAnswered: true, text: '{"route":"email"}' } }, async world => {
      await fromTerminal(world)
      await world.complete()
      expect(world.sends()).toEqual([])
      expect(world.logs).toContain('shark-overdrive: route not decided: the route was not thread, dm or none')
    }))

  test('route: a thread route for a request not in work goes to the DM', () =>
    inWorld({ presence: 'standby', requests: ['R-1'], model: route('thread', 'R-9') }, async world => {
      await fromTerminal(world)
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'post', args: { to: 'dm', since: SINCE_STANDBY, period: 'standby', text: 'Done: the fix is in.' } }])
    }))

  test('route: a down server leaves the status word down', () =>
    inWorld({ presence: 'standby', serverError: 'no daemon' }, async world => {
      await fromThread(world)
      await world.complete()
      expect(slackLink.state).toBe('down')
      expect(world.logs.some(line => line.includes('route to thread failed: unanswered'))).toBe(true)
    }))
})

describe('the destinations of the route', () => {
  test('route: a thread turn answers in its thread without a model call', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'reply', args: { channel: 'C1', thread: 'T1', text: 'Done: the fix is in.' } }])
      expect(world.modelCalls).toEqual([])
    }))

  test('route: an owner DM turn answers in its DM thread', () =>
    inWorld({ presence: 'away' }, async world => {
      await fromThread(world, DM_TAG)
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'reply', args: { channel: 'D1', thread: 'T2', text: 'Done: the fix is in.' } }])
      expect(world.modelCalls).toEqual([])
    }))

  test('route: a terminal turn asks the model, and none sends nothing', () =>
    inWorld({ presence: 'standby', model: route('none') }, async world => {
      await fromTerminal(world)
      await world.complete()
      expect(world.modelCalls).toHaveLength(1)
      expect(world.modelCalls[0]).toMatchObject({ model: 'opus', timeoutMs: 60_000, effort: 'low' })
      expect(world.sends()).toEqual([])
    }))

  test('route: presence here at the end of the turn sends nothing', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      world.setPresence('here')
      await world.complete()
      expect(world.sends()).toEqual([])
    }))

  test('route: the model routes to the thread of a request in work', () =>
    inWorld({ presence: 'standby', requests: ['R-1'], model: route('thread', 'R-1') }, async world => {
      await world.submit({ origin: { kind: 'task-notification' }, text: 'a task ended' })
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'reply', args: { channel: 'C-R-1', thread: 't-R-1', text: 'Done: the fix is in.' } }])
    }))

  test('route: the model routes to the owner DM of the away period', () =>
    inWorld({ presence: 'away', model: route('dm') }, async world => {
      await world.submit({ origin: { kind: 'task-notification' }, text: 'a task ended' })
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'post', args: { to: 'dm', since: SINCE_AWAY, text: 'Done: the fix is in.' } }])
    }))

  test('route: the model routes to the owner DM of the standby period', () =>
    inWorld({ presence: 'standby', model: route('dm') }, async world => {
      await world.submit({ origin: { kind: 'peer' }, text: 'x' })
      await world.complete()
      expect(world.sends()).toEqual([{ tool: 'post', args: { to: 'dm', since: SINCE_STANDBY, period: 'standby', text: 'Done: the fix is in.' } }])
    }))

  test('route: a channel prompt of another server counts as other', () =>
    inWorld({ presence: 'standby', model: route('dm') }, async world => {
      await world.submit({ origin: { kind: 'channel', server: 'telegram' }, text: THREAD_TAG })
      await world.complete()
      expect(world.modelCalls).toHaveLength(1)
      expect(world.sends()[0]?.tool).toBe('post')
    }))

  test('route: a prompt into a running turn keeps the first origin', () =>
    inWorld({ presence: 'standby', model: route('none') }, async world => {
      await fromTerminal(world)
      await world.submit({ origin: origins.slack, text: THREAD_TAG, turnId: 'running' })
      await world.complete()
      expect([world.modelCalls.length, world.sends()]).toEqual([1, []])
    }))

  test('route: each turn sends at most one message, from its own origin', () =>
    inWorld({ presence: 'standby', model: route('none') }, async world => {
      await fromThread(world)
      await world.complete({ answer: 'first' })
      await fromTerminal(world)
      await world.complete({ answer: 'second' })
      await world.complete({ answer: 'no prompt' })
      expect(world.sends().map(call => call.args.text)).toEqual(['first'])
      expect(world.modelCalls).toHaveLength(2)
    }))

  test('route: a turn with no noted origin counts as other', () =>
    inWorld({ presence: 'standby', model: route('dm') }, async world => {
      await world.complete()
      expect(world.modelCalls).toHaveLength(1)
      expect(world.sends()[0]?.tool).toBe('post')
    }))

  test('route: a dropped prompt does not note its origin', () =>
    inWorld({ presence: 'standby', model: route('none') }, async world => {
      await world.submit({ origin: origins.composer, text: 'x' })
      await world.submitDropped({ origin: origins.slack, text: THREAD_TAG })
      await world.complete()
      expect([world.modelCalls.length, world.sends()]).toEqual([1, []])
    }))
})

describe('what a send carries', () => {
  test('route: a long answer with blocks sends the blocks and attaches the answer', () =>
    inWorld({ presence: 'standby' }, async world => {
      await fromThread(world)
      await world.complete({ answer: SUMMARY_ANSWER })
      expect(world.sends()).toEqual([
        { tool: 'reply', args: { channel: 'C1', thread: 'T1', text: '**Summary:** all done\n\n**Action items:**\n- ship it', attachment: SUMMARY_ANSWER } },
      ])
    }))

  test('route: a dm send carries the attachment too', () =>
    inWorld({ presence: 'away', model: route('dm') }, async world => {
      await fromTerminal(world)
      await world.complete({ answer: SUMMARY_ANSWER })
      expect(world.sends()[0]?.args).toMatchObject({ to: 'dm', since: SINCE_AWAY, attachment: SUMMARY_ANSWER })
    }))
})
