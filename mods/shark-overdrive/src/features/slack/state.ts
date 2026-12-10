import { atom, read, update, type EngineInterface } from 'claude-code'
import type { SlackSettings } from '../../kit/slack'
import type { SlackState } from '../../../types'

/** What the Slack feature keeps in `$.state`, so that a reload of the mod loses nothing: the request in work and the open question of each escalation. */
const slackState = atom({ plugin: 'shark-overdrive', key: 'slack' } as const, { request: null, questions: {} } as SlackState, { shape: 'slack-1' })

export function readSlack($: EngineInterface) {
  return read($, slackState)
}
export function updateSlack($: EngineInterface, change: (value: SlackState) => SlackState) {
  return update($, slackState, change)
}

export type SlackConfig = SlackSettings & { judgeModel: string }

/** The settings of this copy of the mod. The entry sets them once, when it registers the feature. */
export const slackConfig: { value: SlackConfig | null } = { value: null }

export const isSlackOn = () => slackConfig.value?.slack === true
