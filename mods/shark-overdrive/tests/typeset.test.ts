import { describe, expect, test } from 'claude-code/testing'

import { parseMarkdown } from '../src/model/markdown'
import { blockTypst, escapeTypst, hashOf, inlineTypst, toSegments } from '../src/views/reader/typst'
import type { Scope } from '../src/model/health'
import { table } from '../src/ui/panel'

const one = (md: string) => {
  const b = parseMarkdown(md).blocks[0]
  if (b === undefined) throw new Error('no block')
  return blockTypst(b, {})
}

describe('escaping', () => {
  test("a document's markup characters never become Typst code", async () => {
    expect(escapeTypst('#let x = $1 @ref <tag> [a] *b* _c_')).toBe('\\#let x \\= \\$1 \\@ref \\<tag\\> \\[a\\] \\*b\\* \\_c\\_')
  })

  test('inline: bold, italic, code as a raw string, links underlined', async () => {
    expect(inlineTypst('a **b** _c_ `x = "1"` [d](u)')).toBe('a *b* _c_ #raw("x \\= \\"1\\"") #underline[d]'.replace('\\= ', '= '))
  })
})

describe('blockTypst', () => {
  test('headings: level marks, § numbers only where the document has none', async () => {
    expect(parseMarkdown('# T\n\n## Scope\n\n## Data').blocks.map(b => blockTypst(b, {}))).toEqual(['= T', '== §1 Scope', '== §2 Data'])
    // A level that numbers itself gets no § numbers, also on its unnumbered heading.
    expect(parseMarkdown('# T\n\n## Scope\n\n## 2. Data').blocks.map(b => blockTypst(b, {}))).toEqual(['= T', '== Scope', '== 2. Data'])
  })

  test('a table: header row and cells, short rows padded', async () => {
    expect(one('| A | B |\n| - | - |\n| 1 |')).toBe('#table(columns: 2, table.header([A], [B]), [1], [])')
  })

  test('task lists keep their state; code keeps its language and gets a long enough fence', async () => {
    expect(one('- [x] done\n- [ ] todo')).toContain('[☑] done')
    expect(one('```ts\nconst a = 1\n```')).toBe('```ts\nconst a = 1\n```')
    expect(one('````md\n```\n````')).toBe('````md\n```\n````')
  })
})

describe('toSegments', () => {
  test('diagram fences split the typeset parts; each part carries the page setup', async () => {
    const blocks = parseMarkdown('Before\n\n```mermaid\nflowchart TD\nA --> B\n```\n\nAfter').blocks
    const segs = toSegments(blocks, 600, {})
    expect(segs.map(s => s.kind)).toEqual(['typst', 'block', 'typst'])
    const first = segs[0]
    expect(first?.kind === 'typst' ? first.source.startsWith('#set page(width: 600pt') : false).toBe(true)
  })

  test('the cache name changes with the source, and only then', async () => {
    expect(hashOf('abc')).toBe(hashOf('abc'))
    expect(hashOf('abc')).not.toBe(hashOf('abd'))
  })
})
