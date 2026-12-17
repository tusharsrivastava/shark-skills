import { test, expect } from 'claude-code/testing'
import { PREVIEW_CASES, parsePreview, previewInput } from '../src/model/presence-preview'
import { fitPresence, presenceOf } from '../src/model/presence'

const NOW = Date.parse('2026-12-10T22:00:00Z')
const shown = (n: number) => {
  const input = previewInput(n, NOW)
  if (input === null) throw new Error(`no case ${n}`)
  const view = presenceOf(input)
  return { icon: view.icon, state: view.state.text, words: view.words.map(w => w.text), toggleTo: view.toggleTo }
}

test('nine preview cases exist and an unknown case gives none', () => {
  expect(PREVIEW_CASES).toBe(9)
  expect(previewInput(0, NOW)).toBe(null)
  expect(previewInput(10, NOW)).toBe(null)
})

test('R6 the cases draw here, away and standby as the owner decided', () => {
  expect(shown(1)).toEqual({ icon: 'here', state: 'here', words: [], toggleTo: 'away' })
  expect(shown(2)).toEqual({ icon: 'away', state: 'away 3m', words: [], toggleTo: 'here' })
  expect(shown(3)).toEqual({ icon: 'away', state: 'away 7h 42m', words: ['38 allowed', '4 denied', '2 escalated', '1 waiting for you'], toggleTo: 'here' })
  expect(shown(4)).toEqual({ icon: 'away', state: 'away 1d 3h', words: ['112 allowed', '9 denied'], toggleTo: 'here' })
  expect(shown(5)).toEqual({ icon: 'standby', state: 'standby', words: ['no team requests'], toggleTo: 'here' })
  expect(shown(6)).toEqual({ icon: 'standby', state: 'standby', words: ['2 waiting for approval', '1 in progress'], toggleTo: 'here' })
  expect(shown(7)).toEqual({ icon: 'standby', state: 'standby', words: ['1 waiting for approval', '1 in progress', '12 allowed', '1 denied', '1 escalated'], toggleTo: 'here' })
  expect(shown(8)).toEqual(shown(3))
  expect(shown(9)).toEqual({ icon: 'away', state: 'away 7h 42m', words: ['counts not read'], toggleTo: 'here' })
})

test('R1 the words have the owner colours and the failed read is muted', () => {
  const tones = (n: number) => presenceOf(previewInput(n, NOW)!).words.map(w => w.tone)
  expect(presenceOf(previewInput(3, NOW)!).state.tone).toBe('amber')
  expect(tones(3)).toEqual(['green', 'coral', 'violet', 'bright'])
  expect(presenceOf(previewInput(1, NOW)!).state.tone).toBe('steel')
  expect(presenceOf(previewInput(6, NOW)!).state.tone).toBe('orange')
  expect(tones(6)).toEqual(['steel', 'accent'])
  expect(tones(5)).toEqual([null])
  expect(tones(9)).toEqual([null])
})

const text = (segs: { text: string; lead?: string }[]) => segs.map(s => `${s.lead ?? ''}${s.text}`).join('')
const fit = (n: number, columns: number) => {
  const cut = fitPresence(presenceOf(previewInput(n, NOW)!), columns)
  return { first: text(cut.first), second: text(cut.second), hint: cut.hint }
}

test('R2 one line when it fits, with the hint', () => {
  expect(fit(3, 100)).toEqual({ first: 'away 7h 42m · 38 allowed · 4 denied · 2 escalated · 1 waiting for you', second: '', hint: 'p: here' })
})

test('R2 a narrow row continues the words on a second line that starts with a word, no separator', () => {
  expect(fit(3, 44)).toEqual({ first: 'away 7h 42m · 38 allowed · 4 denied', second: '2 escalated · 1 waiting for you', hint: 'p: here' })
})

test('R2 the second line is cut from the right, whole words only', () => {
  expect(fit(3, 30).second).toBe('38 allowed · 4 denied')
  expect(fit(3, 12)).toEqual({ first: 'away 7h 42m', second: '38 allowed', hint: null })
})

test('R2 the hint drops before the state word cuts', () => {
  expect(fit(3, 15).hint).toBe(null)
  expect(fit(3, 15).first).toBe('away 7h 42m')
  expect(fit(1, 13).hint).toBe('p: away')
  expect(fit(1, 8).hint).toBe(null)
  expect(fit(1, 8).first).toBe('here')
})

test('the command words: a case number, off, or a usage error', () => {
  expect(parsePreview('presence 3')).toEqual({ case: 3 })
  expect(parsePreview('presence off')).toEqual({ case: null })
  expect(parsePreview('presence 12')).toEqual({ error: 'usage' })
  expect(parsePreview('')).toEqual({ error: 'usage' })
})
