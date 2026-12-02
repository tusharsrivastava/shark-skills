import { describe, expect, test } from 'claude-code/testing'

import { layersOf, parseFlow } from '../src/model/diagrams/flow'
import { lookOf } from '../src/views/diagrams'
import { barOf, parseGantt } from '../src/model/diagrams/gantt'
import { cellOf, parseZones } from '../src/model/diagrams/zones'

describe('parseFlow', () => {
  const chain = [
    'flowchart TD',
    '  S[Refund total wrong] -->|reproduced| Z1(Zone: rounding)',
    '  Z1 --> C1{Cause C1: half-even}',
    '  C1 -- fix --> F[Use half-up in invoice.total]',
    '  F -.-> S',
    '  classDef bad fill:#f00',
  ].join('\n')

  test('a quoted label keeps brackets, braces and parentheses as text, in each shape (seen 2026-12-02)', async () => {
    const f = parseFlow([
      'flowchart TD',
      '  A["splitEvenly(cents, parts)"] --> G{"share = {floor}?"}',
      '  G -- "no" --> H["[333, 333, 333]<br/>sum 999"]',
      '  H --> R("(round) text") --> X(("[x]"))',
    ].join('\n'))
    expect(f?.nodes.map(n => [n.id, n.shape, n.label])).toEqual([
      ['A', 'box', 'splitEvenly(cents, parts)'],
      ['G', 'diamond', 'share = {floor}?'],
      ['H', 'box', '[333, 333, 333] sum 999'],
      ['R', 'round', '(round) text'],
      ['X', 'circle', '[x]'],
    ])
  })

  test('a <br/> line break in a node or edge label becomes a space (seen in take 4, 2026-12-02)', async () => {
    const f = parseFlow('flowchart TD\n  A["cents % parts,<br/>is dropped"] -->|"one<br>two"| B[x<BR />y]')
    expect(f?.nodes.map(n => n.label)).toEqual(['cents % parts, is dropped', 'x y'])
    expect(f?.edges.map(e => e.label)).toEqual(['one two'])
  })

  test('a label inside a dotted or a thick edge: A -. text .-> B and A == text ==> B (seen in take 5, 2026-12-02)', async () => {
    const f = parseFlow('flowchart TD\n  B -. "remainder is not used" .-> E[Lost cents]\n  E == fix ==> F[Done]')
    expect(f?.edges.map(e => `${e.from}>${e.to}:${e.label}`)).toEqual(['B>E:remainder is not used', 'E>F:fix'])
  })

  test('nodes with shapes and labels, edges with labels, the dotted edge back to the start', async () => {
    const f = parseFlow(chain)
    expect(f?.direction).toBe('TD')
    expect(f?.nodes.map(n => [n.id, n.shape])).toEqual([['S', 'box'], ['Z1', 'round'], ['C1', 'diamond'], ['F', 'box']])
    expect(f?.edges.map(e => `${e.from}>${e.to}:${e.label}`)).toEqual(['S>Z1:reproduced', 'Z1>C1:', 'C1>F:fix', 'F>S:'])
  })

  test('layers follow the chain; the edge back up does not push the start down', async () => {
    const f = parseFlow(chain)
    expect(f === null ? [] : layersOf(f).map(l => l.map(n => n.id))).toEqual([['S'], ['Z1'], ['C1'], ['F']])
  })

  test('chains and & groups: A & B --> C --> D', async () => {
    const f = parseFlow('graph TD\nA & B --> C --> D')
    expect(f?.edges.map(e => `${e.from}>${e.to}`)).toEqual(['A>C', 'B>C', 'C>D'])
    expect(f === null ? [] : layersOf(f).map(l => l.map(n => n.id))).toEqual([['A', 'B'], ['C'], ['D']])
  })

  test('not a flowchart, or a line it cannot read: null, so the source shows', async () => {
    expect(parseFlow('sequenceDiagram\nA->>B: hi')).toBe(null)
    expect(parseFlow('flowchart TD\nA --> B\nthis is not mermaid ((')).toBe(null)
  })

  test('classDef, class, style and A:::name give each node its fill, stroke and text colour', async () => {
    const f = parseFlow([
      'flowchart TD',
      '  A[Kit] --> B[Repo]:::state',
      '  B --> C[Pane]',
      '  classDef logic fill:#CCFBF1,stroke:#0d9488,stroke-width:2px,color:#042f2e',
      '  classDef state,store fill:#fef3c7,stroke:#d97706',
      '  class A logic',
      '  style C fill:#f00,color:#fff',
    ].join('\n'))
    expect(f?.nodes.map(n => n.id)).toEqual(['A', 'B', 'C'])
    expect(f?.styles).toEqual({
      A: { fill: '#ccfbf1', stroke: '#0d9488', color: '#042f2e' },
      B: { fill: '#fef3c7', stroke: '#d97706' },
      C: { fill: '#ff0000', color: '#ffffff' },
    })
  })

  test('order: classDef default, then each class in order, then style; a name or value that is not a hex colour is ignored', async () => {
    const f = parseFlow([
      'flowchart TD',
      '  A --> B',
      '  classDef default stroke:#111111',
      '  classDef one fill:#222222,stroke:red',
      '  classDef two fill:#333333',
      '  class A,B one',
      '  class A two',
      '  class B missing',
      '  style A stroke:#444444,fill:url(x)',
    ].join('\n'))
    expect(f?.styles).toEqual({
      A: { stroke: '#444444', fill: '#333333' },
      B: { stroke: '#111111', fill: '#222222' },
    })
  })

  test('a flowchart with no style lines has no styles', async () => {
    expect(parseFlow('flowchart TD\nA --> B')?.styles).toEqual({})
  })
})

describe('lookOf', () => {
  test('no style: the border and the text take the layer colour, with no background', async () => {
    expect(lookOf({}, '#00aaff')).toEqual({ border: '#00aaff', text: '#00aaff' })
  })

  test('stroke colours the border; fill colours the background; color colours the text', async () => {
    expect(lookOf({ fill: '#fef3c7', stroke: '#d97706', color: '#451a03' }, '#00aaff')).toEqual({ border: '#d97706', background: '#fef3c7', text: '#451a03' })
  })

  test('a fill without a text colour gets black or white text, whichever reads better on it', async () => {
    expect(lookOf({ fill: '#fef3c7' }, '#00aaff')).toEqual({ border: '#fef3c7', background: '#fef3c7', text: '#000000' })
    expect(lookOf({ fill: '#1e3a8a' }, '#00aaff')).toEqual({ border: '#1e3a8a', background: '#1e3a8a', text: '#ffffff' })
  })

  test('stroke alone colours the border and the text', async () => {
    expect(lookOf({ stroke: '#dc2626' }, '#00aaff')).toEqual({ border: '#dc2626', text: '#dc2626' })
  })
})

describe('parseGantt', () => {
  const race = [
    'gantt',
    '  title Two refunds, one balance',
    '  dateFormat X',
    '  axisFormat %Lms',
    '  section Thread A',
    '  read balance  :a1, 0, 3',
    '  write balance :crit, a2, after b1, 2',
    '  section Thread B',
    '  read balance  :b1, 1, 4',
  ].join('\n')

  test('a number axis: start and end; after another task; crit; sections; the unit', async () => {
    const tl = parseGantt(race)
    expect(tl?.title).toBe('Two refunds, one balance')
    expect(tl?.unit).toBe('ms')
    expect(tl?.tasks.map(t => [t.id, t.section, t.start, t.end, t.isCrit])).toEqual([
      ['a1', 'Thread A', 0, 3, false],
      ['a2', 'Thread A', 4, 6, true],
      ['b1', 'Thread B', 1, 4, false],
    ])
  })

  test('a bar on 12 cells: offset and length from the axis', async () => {
    const tl = parseGantt(race)
    const t = tl?.tasks[0]
    expect(tl !== null && t !== undefined ? barOf(t, tl, 12) : null).toEqual({ offset: 0, length: 6 })
  })

  test('after a task the parser has not seen, or a stray line: null', async () => {
    expect(parseGantt('gantt\nx :after nope, 2')).toBe(null)
    expect(parseGantt('gantt\njust words')).toBe(null)
  })
})

describe('parseZones', () => {
  test('axes from the header, the separator skipped, each cell a state with its note', async () => {
    const z = parseZones(['| property | ops | guards |', '| --- | --- | --- |', '| P1 rounding | holds | running |', '| P2 tenant | broken C1 | ? |'].join('\n'))
    expect(z?.axes).toEqual(['ops', 'guards'])
    expect(z?.rows.map(r => [r.property, ...r.cells.map(c => `${c.state}${c.note ? `:${c.note}` : ''}`)])).toEqual([
      ['P1 rounding', 'holds', 'running'],
      ['P2 tenant', 'broken:C1', 'human'],
    ])
  })

  test('cell words and marks', async () => {
    expect(['✓', '✗ C2', '●', 'decide', '-', ''].map(t => cellOf(t).state)).toEqual(['holds', 'broken', 'running', 'human', 'none', 'none'])
  })
})
