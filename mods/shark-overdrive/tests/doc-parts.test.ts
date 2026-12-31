import { describe, expect, test } from 'claude-code/testing'

import { rowId, rowOf, splitBlocks } from '../src/model/doc-parts'
import { parseMarkdown } from '../src/model/markdown'
import { fitsDrawing, MAX_DRAWING_BYTES } from '../src/model/png'

const blocks = (md: string) => parseMarkdown(md).blocks

describe('splitBlocks', () => {
  test('no block is lost, and the order stays', async () => {
    const all = blocks(Array.from({ length: 30 }, (_, i) => `## H${i}\n\n${'x'.repeat(100)}`).join('\n\n'))
    const parts = splitBlocks(all, 500)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.flat()).toEqual(all)
  })

  test('a heading stays with the text below it', async () => {
    const parts = splitBlocks(blocks(`${'a'.repeat(90)}\n\n## Next\n\n${'b'.repeat(90)}`), 100)
    expect(parts.map(p => p.map(b => b.kind))).toEqual([['para'], ['heading', 'para']])
  })

  test('a block over the limit is a part of its own; an empty document is one part', async () => {
    expect(splitBlocks(blocks(`short\n\n${'a'.repeat(300)}\n\nshort`), 100).length).toBe(3)
    expect(splitBlocks([], 100)).toEqual([[]])
  })
})

describe('row ids', () => {
  test('a row id gives back its document and part', async () => {
    expect([rowId('doc-7', 0), rowId('doc-7', 1)]).toEqual(['doc-7', 'doc-7-p2'])
    expect([rowOf('doc-7'), rowOf('doc-7-p2')]).toEqual([{ doc: 'doc-7', part: 0 }, { doc: 'doc-7', part: 1 }])
    expect(rowOf('other')).toBeNull()
  })
})

describe('fitsDrawing', () => {
  test('the limit counts the decoded bytes together; a file counts as 0', async () => {
    const half = { png: 'A'.repeat(Math.floor(MAX_DRAWING_BYTES / 6) * 4) }
    expect(fitsDrawing([half, half])).toBe(true)
    expect(fitsDrawing([half, half, { png: 'AAAA' }, { png: 'AAAA' }])).toBe(false)
    expect(fitsDrawing([half, half, { file: '/a.png', format: 'png' }])).toBe(true)
  })
})
