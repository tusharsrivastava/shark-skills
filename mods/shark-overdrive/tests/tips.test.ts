import { describe, expect, test } from 'claude-code/testing'
import { EMPTY_HISTORY, nextSession, pickTip, type TipEntry, type TipHistory } from '../src/kit/tip-pick'
import { OVERDRIVE_TIPS } from '../src/kit/tips-overdrive'
import { PRESENCE_COMMAND } from '../src/kit/presence'

// Owner, 2026-12-16: the mod picks the tips as the engine picks spinnerTipsOverride entries: the tip unshown the
// longest, ties to priority, then order, with cooldownSessions; the mod keeps the history, the engine keeps none.
const tip = (id: string, priority = 0, cooldownSessions = 0): TipEntry => ({ id, text: `text of ${id}`, priority, cooldownSessions })

/** Picks `n` tips in a row and gives their ids and the history after them. */
function picks(entries: TipEntry[], history: TipHistory, n: number) {
  const ids: (string | null)[] = []
  let h = history
  for (let i = 0; i < n; i++) {
    const picked = pickTip(entries, h)
    ids.push(picked?.entry.id ?? null)
    if (picked) h = picked.history
  }
  return { ids, history: h }
}

describe('the tip picker', () => {
  test('a tip never shown comes first; among them the higher priority, then the order', () => {
    const entries = [tip('a'), tip('b', 1), tip('c'), tip('d', 1)]
    expect(picks(entries, nextSession(EMPTY_HISTORY, []), 4).ids).toEqual(['b', 'd', 'a', 'c'])
  })

  test('each tip shows one time before any tip shows again, also across sessions', () => {
    const entries = [tip('a'), tip('b'), tip('c')]
    const first = picks(entries, nextSession(EMPTY_HISTORY, []), 2)
    const second = picks(entries, nextSession(first.history, entries.map(e => e.id)), 4)
    expect([...first.ids, ...second.ids]).toEqual(['a', 'b', 'c', 'a', 'b', 'c'])
  })

  test('a tip with cooldownSessions waits that many sessions after the session it showed', () => {
    const entries = [tip('a', 1, 2), tip('b')]
    const ids = entries.map(e => e.id)
    const s1 = picks(entries, nextSession(EMPTY_HISTORY, ids), 1)
    const s2 = picks(entries, nextSession(s1.history, ids), 2)
    const s3 = picks(entries, nextSession(s2.history, ids), 1)
    expect([s1.ids, s2.ids, s3.ids]).toEqual([['a'], ['b', 'b'], ['a']])
  })

  test('no tip when each tip waits for its cooldown', () => {
    const entries = [tip('a', 0, 1)]
    expect(picks(entries, nextSession(EMPTY_HISTORY, ['a']), 2).ids).toEqual(['a', null])
  })

  test('a new session drops the history of a tip that is gone', () => {
    const shown = picks([tip('a'), tip('b')], nextSession(EMPTY_HISTORY, []), 2).history
    expect(Object.keys(nextSession(shown, ['b']).shown)).toEqual(['b'])
  })
})

describe('the overdrive tips', () => {
  const COMMANDS = ['shark-pane', 'shark-settings', 'shark-read', PRESENCE_COMMAND, 'shark-music', 'shark-overdrive:setup-slack']

  test('each entry has the shape and the limits of a spinner tip, with a unique id', () => {
    for (const e of OVERDRIVE_TIPS) {
      expect(/^shark\.[a-eo]\d\d$/.test(e.id)).toBe(true)
      expect(e.text.length > 0 && e.text.length <= 500 && !/[\n\r\t]/.test(e.text)).toBe(true)
      expect(Number.isInteger(e.priority) && e.priority >= -10 && e.priority <= 10).toBe(true)
      expect(Number.isInteger(e.cooldownSessions) && e.cooldownSessions >= 0 && e.cooldownSessions <= 1000).toBe(true)
    }
    expect(new Set(OVERDRIVE_TIPS.map(e => e.id)).size).toBe(OVERDRIVE_TIPS.length)
  })

  test('each command that a tip names is a command of the mod', () => {
    for (const e of OVERDRIVE_TIPS) {
      for (const m of e.text.matchAll(/\/(shark-[a-z:-]+)/g)) expect(COMMANDS).toContain(m[1])
    }
  })
})
