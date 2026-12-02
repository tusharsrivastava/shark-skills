import { describe, expect, test } from 'claude-code/testing'

import { parseMarkdown, spansOf } from '../src/model/markdown'
import type { Scope } from '../src/model/health'

const SPEC = [
  '# Refund spec',
  '',
  'Intro with **bold**, `code` and a [link](https://x).',
  '',
  '## Scope',
  '',
  '- one',
  '  continued',
  '  - nested',
  '- two',
  '',
  '## Rules',
  '',
  '### Rounding',
  '',
  '| Case | Mode |',
  '| --- | --- |',
  '| totals | half-up |',
  '',
  '> A note.',
  '',
  '```mermaid',
  'flowchart TD',
  'A --> B',
  '```',
  '',
  '---',
  '',
  '### Tenants',
  '',
  'Text that runs',
  'over two lines.',
].join('\n')

describe('parseMarkdown', () => {
  test('the title, and numbered sections below it', async () => {
    const d = parseMarkdown(SPEC)
    expect(d.title).toBe('Refund spec')
    expect(d.sections.map(s => `${s.num} ${s.title}`)).toEqual(['1 Scope', '2 Rules', '2.1 Rounding', '2.2 Tenants'])
  })

  test('each block kind, in order', async () => {
    const kinds = parseMarkdown(SPEC).blocks.map(b => b.kind)
    expect(kinds).toEqual(['heading', 'para', 'heading', 'list', 'heading', 'heading', 'table', 'quote', 'code', 'rule', 'heading', 'para'])
  })

  test('list continuation, depth; table; fenced code; joined paragraph lines', async () => {
    const blocks = parseMarkdown(SPEC).blocks
    const list = blocks.find(b => b.kind === 'list')
    expect(list?.kind === 'list' ? list.items : []).toEqual([
      { text: 'one continued', depth: 0, task: null },
      { text: 'nested', depth: 1, task: null },
      { text: 'two', depth: 0, task: null },
    ])
    const table = blocks.find(b => b.kind === 'table')
    expect(table?.kind === 'table' ? [table.header, table.rows] : []).toEqual([['Case', 'Mode'], [['totals', 'half-up']]])
    const code = blocks.find(b => b.kind === 'code')
    expect(code?.kind === 'code' ? [code.lang, code.source] : []).toEqual(['mermaid', 'flowchart TD\nA --> B'])
    const last = blocks[blocks.length - 1]
    expect(last?.kind === 'para' ? last.text : '').toBe('Text that runs over two lines.')
  })

  test('a heading that numbers itself ("1. What") keeps its number and gets no §', async () => {
    const d = parseMarkdown('# T\n\n## 1. What the user sees\n\n## 2. Data\n\n### 2.1 Rows')
    expect(d.sections.map(s => `${s.num}|${s.title}`)).toEqual(['1|What the user sees', '2|Data', '2.1|Rows'])
    const first = d.blocks[1]
    expect(first?.kind === 'heading' ? first.num : 'x').toBe('')
  })

  test('mixed: when a level numbers itself, its unnumbered headings get no number (no §1 twice)', async () => {
    const d = parseMarkdown('# T\n\n## Outcome\n\n## 1. What the user sees\n\n## 2. Data\n\n### Rows')
    expect(d.sections.map(s => `${s.num}|${s.title}`)).toEqual(['|Outcome', '1|What the user sees', '2|Data', '2.1|Rows'])
  })

  test('without a single title, the top headings are numbered from §1', async () => {
    expect(parseMarkdown('## A\n\n## B\n\n### B1').sections.map(s => s.num)).toEqual(['1', '2', '2.1'])
  })
})

describe('spansOf', () => {
  test('bold, code, link and italic spans, with the plain text between', async () => {
    expect(spansOf('a **b** `c` [d](u) *e* f').map(s => `${s.style}:${s.text}`)).toEqual([
      'plain:a ',
      'bold:b',
      'plain: ',
      'code:c',
      'plain: ',
      'link:d',
      'plain: ',
      'italic:e',
      'plain: f',
    ])
  })
})
