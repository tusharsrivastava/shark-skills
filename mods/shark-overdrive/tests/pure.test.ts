import { describe, expect, test } from 'claude-code/testing'

import { answerLine, appended, explainLine, gateName, layoutOf, parseSections, questionsIn } from '../hooks/board-pane'
import { base64, brailleCell, sparkText } from '../hooks/sonar'

// The parts that broke while the panel was built: each case is a failure seen.

describe('questionsIn', () => {
  test('numbered items under a questions lead-in', async () => {
    const qs = questionsIn('Intro.\n\n**Decisions for you:**\n1. **Name:** a or b?\n2. Keep it?\n\nDone.')
    expect(qs.map(q => q.text)).toEqual(['Name: a or b?', 'Keep it?'])
    expect(qs.every(q => !q.isDefault)).toBe(true)
  })

  test('bullets under "taken by default" are default items; table rows are not questions', async () => {
    const text = [
      '| `? Waiting for you (N)` | plus "taken by default" lines |',
      '**Taken by default, for you to confirm:**',
      '- Questions come from both places.',
      '- The board opens only on command.',
      '',
      '**Not verified:**',
      '- something',
    ].join('\n')
    const qs = questionsIn(text)
    expect(qs.map(q => q.text)).toEqual(['Questions come from both places.', 'The board opens only on command.'])
    expect(qs.every(q => q.isDefault)).toBe(true)
  })

  test('a reply with no lead-in has no questions', async () => {
    expect(questionsIn('All done. The tests pass.\n\n1. a list that is not a question')).toEqual([])
  })
})

describe('gateName', () => {
  test('names a runner at the start of a step', async () => {
    expect(gateName('cd /repo && time node --test hooks/*.test.mjs 2>&1 | tail -8')).toBe('node --test')
    expect(gateName('CI=1 npx vitest run src')).toBe('vitest')
    expect(gateName('uv run pytest -q')).toBe('pytest')
    expect(gateName('make check')).toBe('make check')
  })

  test('the word gate inside a script or a grep is not a gate run', async () => {
    expect(gateName('D=/x; claude plugin validate $D 2>&1 | grep -E "error|gate"')).toBe(null)
    expect(gateName("python3 - <<'PY'\nconst gateState = 1\nPY")).toBe(null)
  })
})

describe('sonar encoding', () => {
  test('base64 is standard and padded', async () => {
    expect(base64(new Uint8Array([]))).toBe('')
    expect(base64(new Uint8Array([102]))).toBe('Zg==')
    expect(base64(new Uint8Array([102, 111]))).toBe('Zm8=')
    expect(base64(new Uint8Array([102, 111, 111]))).toBe('Zm9v')
  })

  test('braille cells fill from the bottom', async () => {
    expect(String.fromCodePoint(brailleCell(0, 0))).toBe('⠀')
    expect(String.fromCodePoint(brailleCell(1, 1))).toBe('⣀')
    expect(String.fromCodePoint(brailleCell(4, 4))).toBe('⣿')
  })

  test('the text chart keeps a baseline at zero', async () => {
    expect(sparkText([0, 0, 4, 2], 2)).toBe('▁█')
  })
})

describe('parseSections', () => {
  test('keeps known blocks in order, drops unknown ones, falls back to the default', async () => {
    expect(parseSections('lanes,waiting,session')).toEqual(['lanes', 'waiting', 'session'])
    expect(parseSections('waiting,bogus,waiting')).toEqual(['waiting'])
    expect(parseSections('')).toEqual(['health', 'waiting', 'session'])
  })
})

describe('layoutOf', () => {
  const base = { placement: 'dock', layout: 'auto' as const, sections: ['health', 'waiting', 'session'] as ('waiting' | 'health' | 'lanes' | 'session')[], hasHandoff: false, hasGrades: true, bodyRows: 60 }

  test('docked: code health on top, waiting under it, session the footer; no lines between, the rest split 1:1', async () => {
    const l = layoutOf(base)
    expect(l.isDock).toBe(true)
    expect(l.order).toEqual(['health', 'waiting', 'session'])
    // 60 - 3 header - 7 footer = 50, split in two.
    expect([l.heightOf('health'), l.heightOf('waiting'), l.heightOf('session')]).toEqual([25, 25, undefined])
  })

  test('an odd row count leaves no empty row under the footer: the first block takes the extra row', async () => {
    const l = layoutOf({ ...base, bodyRows: 61 })
    // 61 - 3 header - 7 footer = 51 = 26 + 25.
    expect([l.heightOf('health'), l.heightOf('waiting')]).toEqual([26, 25])
  })

  test('the last block over the footer grows into any row the count misses, so the footer sits on the bottom', async () => {
    const l = layoutOf(base)
    expect([l.growsOf('health'), l.growsOf('waiting'), l.growsOf('session')]).toEqual([false, true, false])
    expect(layoutOf({ ...base, layout: 'mini' }).growsOf('waiting')).toBe(false)
  })

  test('health before any grade keeps its content height; waiting takes the rest', async () => {
    const l = layoutOf({ ...base, hasGrades: false })
    // 60 - 3 header - 7 session - 8 health (frame, header, rule, line, live line, rule, footer) = 42.
    expect([l.heightOf('waiting'), l.heightOf('health')]).toEqual([42, undefined])
  })

  test('mini and inline: no frames, no fixed heights', async () => {
    expect(layoutOf({ ...base, layout: 'mini' }).isDock).toBe(false)
    expect(layoutOf({ ...base, placement: 'inline' }).heightOf('waiting')).toBe(undefined)
  })
})

describe('waiting prompts', () => {
  const q = { text: 'Precedence: local rows win?', isDefault: true, from: 'reply' as const }

  test('a click asks Claude to explain; a adds the answer line (owner, 2026-11-29)', async () => {
    expect(explainLine(1, q)).toBe('Explain question 2 (Precedence: local rows win?): the options, the trade-offs and your recommendation.')
    expect(answerLine(1, q)).toBe('Answer to 2 (Precedence: local rows win?): ')
  })

  test('the line goes after what the box holds, on a new line; never replaces it', async () => {
    expect(appended('', 'X')).toBe('X')
    expect(appended('my notes', 'X')).toBe('\nX')
    expect(appended('my notes\n', 'X')).toBe('X')
  })
})
