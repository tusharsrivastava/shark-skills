import { describe, expect, test } from 'claude-code/testing'
import type { Ship } from '../types'

import { answerLine, appended, backlogOf, explainAllLine, explainLine, handoffOf, layoutOf, parseSections, startLine, todoOf, touchesStore } from '../src/model/board'
import { iconSet } from '../src/ui/icons'
import { hasRoomForFooter } from '../src/ui/panel'
import { gateText, sessionPanel, shipText } from '../src/views/board/session'
import { projectPanel } from '../src/views/board/project'
import { widgetLine } from '../src/views/board/top'
import { ACCENT, AMBER, CORAL, HOVER } from '../src/ui/palette'
import { base64, brailleCell, sparkText } from '../src/ui/braille'

// The parts that broke while the panel was built: each case is a failure seen.

describe('touchesStore', () => {
  // Seen 2026-11-29: answers recorded mid-turn showed as open until the turn ended.
  test('a Bash call that runs decisions.mjs refreshes Waiting at once; other calls do not', async () => {
    expect(touchesStore('node skills/handoff/scripts/decisions.mjs answer D-1 --answer yes')).toBe(true)
    expect(touchesStore('D=x/decisions.mjs; node $D list --open')).toBe(true)
    expect(touchesStore('git status')).toBe(false)
  })
  // Owner, 2026-12-05 (T-20261205-e264): a task moved to Todo, or edited, showed only after r.
  test('a Bash call that runs tasks.mjs refreshes the Project tab at once', async () => {
    expect(touchesStore('node skills/handoff/scripts/tasks.mjs move T-1 --list next --top')).toBe(true)
    expect(touchesStore('node "$K/skills/handoff/scripts/tasks.mjs" edit T-1 --title x')).toBe(true)
    expect(touchesStore('node mytasks.mjs list')).toBe(false)
  })
})

describe('handoffOf', () => {
  test('the facts of health.mjs handoff --json; anything else is no handoff', async () => {
    expect(handoffOf('{"code":0,"handoff":{"path":"HANDOFF.md","next":["Fix the split"],"queue":3}}')).toEqual({ path: 'HANDOFF.md', next: ['Fix the split'], queue: 3, queued: [], backlog: [], ship: null })
    expect(handoffOf('{"code":0,"handoff":{"path":"HANDOFF.md","next":[],"queue":0,"backlog":["Add B",3]}}')?.backlog).toEqual(['Add B'])
    expect(handoffOf('{"code":0,"handoff":{"path":"HANDOFF.md","next":[],"queue":2,"queued":["No check reads the scripts","A slow scan"]}}')?.queued).toEqual(['No check reads the scripts', 'A slow scan'])
    expect(handoffOf('{"code":0,"handoff":null}')).toBe(null)
    expect(handoffOf('not json')).toBe(null)
  })
})

// D-20261216-56cc: a started Backlog item stayed in Backlog until close; the pane now gets each item with its id and state.
describe('task items with ids', () => {
  const ITEMS = { next: [{ id: 'T-1', text: 'Wish A', started: true }, { id: 'T-2', text: 'Ship B', started: false }], queue: [], backlog: [{ id: 'T-3', text: 'Add C', started: false }] }
  const json = JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: ['Wish A', 'Ship B'], queue: 0, backlog: ['Add C'], items: ITEMS } })

  test('handoffOf keeps the items of a kit that sends them; none from an older kit', async () => {
    expect(handoffOf(json)?.items).toEqual(ITEMS)
    expect(handoffOf('{"code":0,"handoff":{"path":"HANDOFF.md","next":["A"],"queue":0}}')?.items).toBe(undefined)
    expect(handoffOf(JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: [], queue: 0, items: { next: [{ id: 3 }] } } }))?.items).toBe(undefined)
  })

  test('Todo marks each started item current and keeps the ids; a board without items keeps the old rule', async () => {
    const board = { questions: [], next: ['Wish A', 'Ship B'], queue: 0, backlog: ['Add C'], items: ITEMS, handoffPath: 'HANDOFF.md', branch: null, changed: null }
    expect(todoOf(board)).toEqual([{ id: 'T-1', text: 'Wish A', kind: 'current' }, { id: 'T-2', text: 'Ship B', kind: 'next' }])
    expect(backlogOf(board)).toEqual([{ id: 'T-3', text: 'Add C', kind: 'backlog' }])
    expect(todoOf({ ...board, items: undefined })).toEqual([{ text: 'Wish A', kind: 'current' }, { text: 'Ship B', kind: 'next' }])
  })

  test('the start line names the id when the item has one', async () => {
    expect(startLine({ id: 'T-3', text: 'Add C', kind: 'backlog' })).toBe('Start item T-3: Add C')
    expect(startLine({ text: 'Add C', kind: 'backlog' })).toBe('Start this item: Add C')
  })
})

// T-20261202-5970, D-20261203-8d93: the kit computes the ship answer; the pane only draws it in place of the next row.
describe('the ship row', () => {
  const SHIP: Ship = { state: 'not-ready', shipped: '0.3.3', next: '0.4.0', factors: [{ id: 'bench', text: 'not bench tested' }], firstFactor: { id: 'bench', text: 'not bench tested' } }
  test('handoffOf reads the ship answer of handoff --json; none from an older kit', async () => {
    expect(handoffOf(JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: [], queue: 0 }, ship: SHIP }))?.ship).toEqual(SHIP)
    expect(handoffOf('{"code":0,"handoff":{"path":"HANDOFF.md","next":[],"queue":0}}')?.ship).toBe(null)
    expect(handoffOf(JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: [], queue: 0 }, ship: { state: 'odd' } }))?.ship).toBe(null)
    expect(handoffOf(JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: [], queue: 0 }, ship: { state: 'multi-repo', repositories: ['api'] } }))?.ship).toEqual({ state: 'multi-repo', repositories: ['api'] })
  })

  test('the text and the colour of each state', async () => {
    expect(shipText({ ...SHIP, state: 'shipped', next: null, factors: [], firstFactor: null })).toEqual({ text: 'shipped 0.3.3', head: 'shipped 0.3.3', tail: '', colour: ACCENT })
    expect(shipText({ ...SHIP, state: 'shippable', factors: [], firstFactor: null })).toEqual({ text: 'next 0.4.0 · shippable', head: 'next 0.4.0', tail: ' · shippable', colour: ACCENT })
    expect(shipText(SHIP)).toEqual({ text: 'next 0.4.0 · not ready: not bench tested', head: 'next 0.4.0', tail: ' · not ready: not bench tested', colour: AMBER })
    // Owner, 2026-12-04: a factor with a count shows it.
    const missing = { id: 'missing', text: 'missing features', count: 2 }
    expect(shipText({ ...SHIP, factors: [missing], firstFactor: missing }).tail).toBe(' · not ready: missing features (2)')
    // D-20261203-ff0b: sync comes before the judgement.
    expect(shipText({ ...SHIP, state: 'not-pushed', sync: { ahead: 3, behind: 1 } })).toEqual({ text: 'next 0.4.0 · not pushed (3)', head: 'next 0.4.0', tail: ' · not pushed (3)', colour: AMBER })
    expect(shipText({ ...SHIP, state: 'not-pulled', sync: { ahead: 0, behind: 2 } }).tail).toBe(' · not pulled (2)')
    expect(handoffOf(JSON.stringify({ code: 0, handoff: { path: 'HANDOFF.md', next: [], queue: 0 }, ship: { ...SHIP, state: 'not-pushed', sync: { ahead: 1, behind: 0 } } }))?.ship?.state).toBe('not-pushed')
  })

  test('the SESSION block shows the ship row in place of next; without a ship answer the next row stays', async () => {
    const el = { Box: 'Box', Text: 'Text', Button: 'Button' }
    const board = { questions: [], next: ['Ship A'], queue: 0, handoffPath: 'HANDOFF.md', branch: 'next', changed: 0 }
    const look = { kind: 'idle', text: 'idle', word: 'READY' } as const
    const drawn = (b: object) => JSON.stringify(sessionPanel(el as never, iconSet('plain'), { board: b as never, lastGate: null, look, width: 60, presence: { state: 'here', counts: null, threads: null, now: 0 }, sonar: null, refresh: null }).area)
    expect(drawn({ ...board, ship: SHIP })).toContain('"label":"next 0.4.0"')
    expect(drawn({ ...board, ship: SHIP })).toContain(' · not ready: not bench tested')
    expect(drawn({ ...board, ship: SHIP })).toContain(`"hover":${JSON.stringify({ scope: 'ship-row', backgroundColor: HOVER })}`)
    expect(drawn({ ...board, ship: SHIP })).not.toContain('Ship A')
    expect(drawn(board)).toContain('Ship A')
  })
})

// The kit decides the gate's status (its test record in the grade); the pane only draws it.
describe('gateText', () => {
  const VERDICT = { green: 'green', red: 'red', stale: 'old' } as const
  const run = (state: 'green' | 'red' | 'stale') => ({ command: 'gate:fast', passed: 1, failed: 0, at: 1, ms: 2500, state, verdict: VERDICT[state] })
  const icons = { ok: 'ok', warn: '!', error: 'x' }

  test('the kit state gives the mark and the colour; stale is never green', async () => {
    expect(gateText(run('green'), icons)).toEqual({ text: 'ok gate:fast  3 s', colour: ACCENT })
    expect(gateText(run('red'), icons)).toEqual({ text: 'x gate:fast  3 s', colour: CORAL })
    expect(gateText(run('stale'), icons)).toEqual({ text: '! gate:fast  stale', colour: AMBER })
    expect(gateText(null, icons)).toEqual({ text: '-', colour: undefined })
  })

  // D-20261201-dfbb; the look is the owner's answer of 2026-12-01 to D3.1.
  test('M1: a partial green gate is amber with a half mark and the word', async () => {
    const partial = { ...run('green'), coverage: 'partial' as const, verdict: 'partial' as const, command: 'pytest tests/test_a.py' }
    expect(gateText(partial, { ...icons, half: '◐' })).toEqual({ text: '◐ pytest tests/test_a.py  3 s · part', colour: AMBER })
    expect(gateText({ ...partial, ms: undefined }, { ...icons, half: '◐' })).toEqual({ text: '◐ pytest tests/test_a.py · part', colour: AMBER })
    expect(gateText(partial, icons)).toEqual({ text: 'pytest tests/test_a.py  3 s · part', colour: AMBER })
  })
  test('M2: a whole or unknown coverage adds no word', async () => {
    expect(gateText({ ...run('green'), coverage: 'whole' }, icons)).toEqual({ text: 'ok gate:fast  3 s', colour: ACCENT })
    expect(gateText(run('green'), { ...icons, half: '◐' })).toEqual({ text: 'ok gate:fast  3 s', colour: ACCENT })
  })
  test('M3: only a green gate can be partial', async () => {
    for (const state of ['red', 'stale'] as const) expect(gateText({ ...run(state), coverage: 'partial' as const }, icons)).toEqual(gateText(run(state), icons))
  })
  test('the desktop widget shows the half mark of a partial gate', async () => {
    const text = (coverage?: 'whole' | 'partial') => JSON.stringify(widgetLine({ Text: 'Text' } as never, iconSet('plain'), 0, 0, { ...run('green'), coverage, verdict: coverage === 'partial' ? 'partial' as const : 'green' as const }))
    expect([text('partial').includes('gate ◐'), text('whole').includes('gate ✓'), text().includes('gate ✓')]).toEqual([true, true, true])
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
    expect(parseSections('')).toEqual(['session', 'health', 'waiting'])
  })
})

describe('layoutOf', () => {
  const base = { placement: 'dock', layout: 'auto' as const, sections: ['health', 'waiting', 'session'] as ('waiting' | 'health' | 'lanes' | 'session')[], hasHandoff: false, hasGrades: true, bodyRows: 60 }

  test('docked: code health on top, waiting under it, session last; no lines between, the rest split 1:1', async () => {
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

  // D-20261130-908e: Session first by default; each block at its place in the setting.
  test('session first: it keeps its content height, the rest split 1:1, and the last block takes the slack', async () => {
    const l = layoutOf({ ...base, sections: parseSections('session,health,waiting') })
    expect(l.order).toEqual(['session', 'health', 'waiting'])
    expect([l.heightOf('session'), l.heightOf('health'), l.heightOf('waiting')]).toEqual([undefined, 25, 25])
    expect(l.growsOf('waiting')).toBe(true)
  })

  test('the default order has session first; a saved order keeps its own', async () => {
    expect(parseSections('')).toEqual(['session', 'health', 'waiting'])
    expect(parseSections('health,waiting,session')).toEqual(['health', 'waiting', 'session'])
  })

  // Seen 2026-11-30: at 24 rows every growing block had 6 rows (2 of content, no footer).
  test('a short pane: the first blocks in the setting that fit are full, the others are one line each', async () => {
    const at = (bodyRows: number, order = 'session,health,waiting') => {
      const l = layoutOf({ ...base, sections: parseSections(order), bodyRows })
      return [l.order.map(n => (l.isCompact(n) ? `${n}:1` : `${n}:${l.heightOf(n) ?? 'own'}`)).join(' '), l.rowsUsed <= bodyRows]
    }
    expect(at(60)).toEqual(['session:own health:25 waiting:25', true])
    expect(at(30)).toEqual(['session:own health:10 waiting:10', true])
    expect(at(24)).toEqual(['session:own health:13 waiting:1', true])
    expect(at(20)).toEqual(['session:own health:9 waiting:1', true])
    expect(at(14)).toEqual(['session:own health:1 waiting:1', true])
    expect(at(8)).toEqual(['session:1 health:1 waiting:1', true])
    expect(at(24, 'health,waiting,session')).toEqual(['health:10 waiting:10 session:1', true])
  })
  test('a short pane with a block that keeps its content height (not graded): it counts too', async () => {
    const l = layoutOf({ ...base, sections: parseSections('session,health,waiting'), hasGrades: false, bodyRows: 24 })
    expect(l.order.map(n => l.isCompact(n))).toEqual([false, false, true])
    expect(l.rowsUsed <= 24).toBe(true)
  })
  test('mini and inline have no short layout', async () => {
    expect(layoutOf({ ...base, layout: 'mini', bodyRows: 10 }).isCompact('waiting')).toBe(false)
  })

  test('mini and inline: no frames, no fixed heights', async () => {
    expect(layoutOf({ ...base, layout: 'mini' }).isDock).toBe(false)
    expect(layoutOf({ ...base, placement: 'inline' }).heightOf('waiting')).toBe(undefined)
  })
})

describe('waiting prompts', () => {
  const q = { id: 'D-20261129-a3f2', text: 'Precedence: local rows win?', isDefault: true }

  test('a click asks Claude to explain; a adds the answer line (owner, 2026-11-29)', async () => {
    expect(explainLine(q)).toBe('Explain decision D-20261129-a3f2 (Precedence: local rows win?): the options, the trade-offs and your recommendation.')
    expect(answerLine(q)).toBe('Answer to decision D-20261129-a3f2 (Precedence: local rows win?): ')
  })

  test('the line goes after what the box holds, on a new line; never replaces it', async () => {
    expect(appended('', 'X')).toBe('X')
    expect(appended('my notes', 'X')).toBe('\nX')
    expect(appended('my notes\n', 'X')).toBe('X')
  })
})

// Owner, 2026-11-30: one key explains every open question, so the person need not press a number for each.
describe('explain all', () => {
  const q = (id: string) => ({ id, text: `Question ${id}?`, isDefault: false }) as Parameters<typeof explainLine>[0]

  test('names every question, asks for the full explanation, and numbers them for the answers', async () => {
    const line = explainAllLine([q('D-1'), q('D-2')])
    expect(line).toContain('Explain the 2 open questions (D-1, D-2)')
    for (const part of ['options', 'trade-offs', 'recommendation', 'number']) expect(line).toContain(part)
  })

  test('one question: singular', async () => {
    expect(explainAllLine([q('D-1')])).toContain('Explain the open question (D-1)')
  })
})

describe('the PROJECT block, Questions tab', () => {
  const el = { Box: 'Box', Text: 'Text', Button: 'Button' }
  const data = (n: number) => ({ questions: Array.from({ length: n }, (_, i) => ({ id: `D-${i}`, text: 't', isDefault: false })), tab: 'questions' as const, todo: [], backlog: [], width: 50, selected: 0, onTab: () => () => {}, onStart: () => () => {}, onExplain: () => () => {}, onExplainAll: () => {}, onAnswer: () => {}, selectedTodo: null, onToBacklog: () => {} })

  test('the keys are in the footer, as in the other blocks', async () => {
    const spec = projectPanel(el as never, iconSet('plain'), data(2))
    expect(JSON.stringify(spec.footer)).toContain('explain all')
    expect(JSON.stringify(spec.keys ?? null)).not.toContain('explain-all')
  })

  // Owner, 2026-12-02: "nothing open" read as a project without work.
  test('the header shows the open count, and nothing without a question', async () => {
    expect([2, 0].map(n => projectPanel(el as never, iconSet('plain'), data(n)).status?.text)).toEqual(['2 open', undefined])
  })

  // Owner, 2026-11-30: without a question the block had no footer, unlike the block above it.
  test('without a question the footer stays, with the same words and no key to press', async () => {
    const footer = JSON.stringify(projectPanel(el as never, iconSet('plain'), data(0)).footer ?? null)
    for (const part of ['explain all', '1-9 explain one', 'answer']) expect(footer).toContain(part)
    expect(footer).not.toContain('hotkey')
  })
})

describe('a footer in a short block', () => {
  // Seen 2026-11-30 in a 24-row terminal: the footers pushed the titles and the rows out of their blocks.
  test('needs room for the frame, the header, one row and itself; else the header and the rows stay', async () => {
    expect([undefined, 12, 7].map(hasRoomForFooter)).toEqual([true, true, true])
    expect([6, 4].map(hasRoomForFooter)).toEqual([false, false])
  })
})
