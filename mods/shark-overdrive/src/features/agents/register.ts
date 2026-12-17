import { laneEnded, laneNamed, laneStarted } from '../board/lanes'
import { noteAgent } from '../../kit/slack-state'
import { facts } from '../session-facts'
import type { On } from 'claude-code'

const isShark = (name: string) => name.startsWith('shark:')

let spawns = 0

/** Registers the agent hooks: each agent goes to the side panel, and each shark:* agent sets the mode. */
export const registerAgents = (on: On) => {
  on('agent.spawn', async ($, e, next) => {
    const token = `spawn-${Date.now()}-${spawns++}`
    const resumed = e.resume?.agentId
    await laneStarted($, { type: e.subagentType, goal: e.description, token, resumed })
    if (isShark(e.subagentType)) {
      facts.sharkAgents += 1
      $.ui.invalidate('ui.render')
    }
    const undo = async () => {
      await laneEnded($, { agentId: resumed, token, type: e.subagentType, status: 'stopped' })
      if (isShark(e.subagentType)) facts.sharkAgents = Math.max(0, facts.sharkAgents - 1)
      $.ui.invalidate('ui.render')
    }
    let started
    try {
      started = await next(e)
    } catch (err) {
      await undo()
      throw err
    }
    if ('deny' in started && started.deny !== undefined) await undo()
    else if (started.agentId !== undefined) {
      await laneNamed($, token, started.agentId)
      await noteAgent($, e.prompt, started.agentId)
    }
    return started
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    await laneEnded($, { agentId: e.agentId, type: e.subagentType, status: e.status })
    if (isShark(e.subagentType)) {
      facts.sharkAgents = Math.max(0, facts.sharkAgents - 1)
      $.ui.invalidate('ui.render')
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
