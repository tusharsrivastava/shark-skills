import { describe, expect, test } from 'claude-code/testing'
import { escalatedOutcome, grantedOutcome, NO_ROUTING, readJudgement, STILL_UNCLEAR } from '../src/features/away/judge'

const ESCALATED = 'Away mode is on: escalated to the owner in Slack; continue with other work.'

describe('away mode escalation and owner grant outcomes', () => {
  test('B11 a routed escalation is the escalate verdict with the exact deny text, not queued', () => {
    expect(escalatedOutcome({ escalation: 'esc-1' }, STILL_UNCLEAR)).toEqual({ verdict: 'escalate', reason: ESCALATED, queued: false, by: 'judge' })
  })

  test('B11 an escalation without Slack routing is the queued deny of its fallback', () => {
    expect(escalatedOutcome(null, STILL_UNCLEAR)).toEqual({ verdict: 'deny', reason: STILL_UNCLEAR, queued: true, by: 'judge' })
    expect(escalatedOutcome(null, NO_ROUTING)).toMatchObject({ verdict: 'deny', queued: true })
  })

  test('B13 an owner grant is an allow by the owner with the Slack context text', () => {
    expect(grantedOutcome()).toEqual({ verdict: 'allow', reason: 'Away mode is on: the owner allowed this call in Slack.', queued: false, by: 'owner' })
  })

  test('B11 the judge reply parser accepts escalate', () => {
    expect(readJudgement('{"verdict":"escalate","reason":"A human must decide."}')).toEqual({ verdict: 'escalate', reason: 'A human must decide.' })
  })
})
