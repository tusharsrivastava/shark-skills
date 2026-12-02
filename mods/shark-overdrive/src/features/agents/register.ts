import { laneEnded, laneNamed, laneStarted } from '../board/lanes'
import { facts } from '../session-facts'
import type { On } from 'claude-code'
const isShark = (name: string) => name.startsWith('shark:')

let spawns = 0 // makes the token of each spawn its own

export const registerAgents = (on: On) => {
  // Agents: every one goes to the side panel; shark:* ones also set the mode.
  on('agent.spawn', async ($, e, next) => {
    // Count first: a report can come before the answer. A refusal or a throw undoes the count.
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
    else if (started.agentId !== undefined) await laneNamed($, token, started.agentId)
    return started
  }).catch(($, e, next) => next(e)) // an observer: a failure here never blocks the agent

  on('agent.report', async ($, e, next) => {
    await laneEnded($, { agentId: e.agentId, type: e.subagentType, status: e.status })
    if (isShark(e.subagentType)) {
      facts.sharkAgents = Math.max(0, facts.sharkAgents - 1)
      $.ui.invalidate('ui.render')
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // an observer: a failure here never loses the report
}
