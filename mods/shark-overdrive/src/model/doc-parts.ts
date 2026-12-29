import type { Block } from './markdown'

/** The characters of one part. Page pictures take about 170 bytes for each character, so a part stays well below 2 MiB. */
const MAX_PART_CHARS = 6000
const IMAGE_CHARS = 3000

const COST: { [K in Block['kind']]: (b: Extract<Block, { kind: K }>) => number } = {
  heading: b => b.text.length,
  para: b => b.text.length,
  quote: b => b.text.length,
  code: b => b.source.length,
  list: b => b.items.reduce((sum, item) => sum + item.text.length, 0),
  table: b => [b.header, ...b.rows].flat().reduce((sum, cell) => sum + cell.length, 0),
  image: () => IMAGE_CHARS,
  rule: () => 0,
}

const costOf = (b: Block) => (COST[b.kind] as (b: Block) => number)(b)

/** Takes the headings from the end of a part, so that they open the next one. */
function takeHeadings(part: Block[]): Block[] {
  let at = part.length
  while (at > 1 && part[at - 1]?.kind === 'heading') at -= 1
  return part.splice(at)
}

/**
 * Splits a document into parts that the reader draws as one transcript row each. A block is never cut.
 *
 * @param maxChars - The characters of one part.
 * @returns The parts in order, at least one.
 * @example
 * ```ts
 * splitBlocks(parseMarkdown('# Short').blocks).length // 1
 * ```
 */
export function splitBlocks(blocks: Block[], maxChars = MAX_PART_CHARS): Block[][] {
  const parts: Block[][] = []
  let part: Block[] = []
  let size = 0
  for (const b of blocks) {
    const cost = costOf(b)
    if (size > 0 && size + cost > maxChars) {
      const next = takeHeadings(part)
      parts.push(part)
      part = next
      size = next.reduce((sum, h) => sum + costOf(h), 0)
    }
    part.push(b)
    size += cost
  }
  return [...parts, part]
}

const ROW_ID = /^(doc-\d+)(?:-p(\d+))?$/

/** Gives the row id of a part, counted from 0. Example: part 1 of `doc-7` is `doc-7-p2`. */
export const rowId = (doc: string, part: number) => (part === 0 ? doc : `${doc}-p${part + 1}`)

/** Reads the document id and the part, counted from 0, from a row id; null when the row is not a document. */
export function rowOf(id: string): { doc: string; part: number } | null {
  const m = ROW_ID.exec(id)
  return m?.[1] === undefined ? null : { doc: m[1], part: m[2] === undefined ? 0 : Number(m[2]) - 1 }
}
