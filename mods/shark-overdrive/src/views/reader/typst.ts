import { parseFlow } from '../../model/diagrams/flow'
import { parseGantt } from '../../model/diagrams/gantt'
import { parseZones } from '../../model/diagrams/zones'
import { ACCENT, AMBER, GREEN, MUTED, STEEL, TRACK } from '../../ui/palette'
import type { Block, ListItem } from '../../model/markdown'
import { spansOf } from '../../model/markdown'
import { rule, table } from '../../ui/panel'

// Markdown blocks to Typst markup, for the typeset reader: a real type scale,
// proportional text, aligned tables and highlighted code, drawn as a picture.
// Diagram fences stay as their own segments: the text diagrams draw them.
// Pure functions; the compile is in register.tsx.

export type Segment = { kind: 'typst'; source: string } | { kind: 'block'; block: Block }

const PAGE_BG = '#0b1c22' // the shark deep-water surface: a readable card on dark and light terminals
const TEXT = '#dce5e1'

/** The page setup and the styles: deep-water card, type scale, code and table looks. */
// Pages about one screen tall: a tall single picture does not draw in every
// terminal (iTerm2), and pages scroll in the transcript like text.
export const PAGE_RATIO = 0.62 // page height / page width

export const preamble = (widthPt: number) =>
  [
    `#set page(width: ${Math.round(widthPt)}pt, height: ${Math.round(widthPt * PAGE_RATIO)}pt, margin: (x: 16pt, y: 12pt), fill: rgb("${PAGE_BG}"))`,
    `#set text(font: ("Inter", "Helvetica Neue", "Arial", "Libertinus Serif"), size: 11pt, fill: rgb("${TEXT}"))`,
    '#set par(justify: false, leading: 0.7em, spacing: 1.1em)',
    `#show heading.where(level: 1): set text(size: 21pt, fill: rgb("${ACCENT}"))`,
    `#show heading.where(level: 2): set text(size: 16pt, fill: rgb("${ACCENT}"))`,
    `#show heading.where(level: 3): set text(size: 13pt, fill: rgb("${STEEL}"))`,
    '#show heading: set block(above: 1.2em, below: 0.7em)',
    `#show raw.where(block: true): block.with(fill: rgb("#10242b"), inset: 9pt, radius: 4pt, width: 100%)`,
    '#show raw: set text(font: ("JetBrains Mono", "Menlo", "DejaVu Sans Mono"), size: 9.5pt)',
    `#show raw.where(block: false): set text(fill: rgb("${AMBER}"))`,
    `#set table(stroke: 0.5pt + rgb("${TRACK}"), inset: 6pt)`,
    `#show table.cell.where(y: 0): set text(weight: "bold", fill: rgb("${ACCENT}"))`,
    `#show link: set text(fill: rgb("${ACCENT}"))`,
    `#show quote: set text(style: "italic", fill: rgb("${STEEL}"))`,
    '',
  ].join('\n')

/** Markup characters escaped, so a document's text never becomes Typst code. */
export const escapeTypst = (s: string) => s.replace(/[\\*_`#$<>@[\]~=+/-]/g, c => `\\${c}`)

/** A Typst string literal. */
const str = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

export function inlineTypst(text: string): string {
  return spansOf(text)
    .map(s => {
      if (s.style === 'bold') return `*${escapeTypst(s.text)}*`
      if (s.style === 'italic') return `_${escapeTypst(s.text)}_`
      if (s.style === 'code') return `#raw(${str(s.text)})`
      if (s.style === 'link') return `#underline[${escapeTypst(s.text)}]`
      return escapeTypst(s.text)
    })
    .join('')
}

const taskMark = (item: ListItem) => (item.task === null ? '' : item.task ? `#text(fill: rgb("${GREEN}"))[☑] ` : `#text(fill: rgb("${MUTED}"))[☐] `)

/** A fence longer than any backtick run in the code. */
const fenceFor = (source: string) => '`'.repeat(Math.max(3, ...(source.match(/`+/g) ?? []).map(m => m.length + 1)))

function tableTypst(b: Extract<Block, { kind: 'table' }>): string {
  const n = b.header.length
  const cell = (c: string) => `[${inlineTypst(c)}]`
  const head = `table.header(${b.header.map(cell).join(', ')})`
  const rows = b.rows.flatMap(r => Array.from({ length: n }, (_, i) => cell(r[i] ?? '')))
  return `#table(columns: ${n}, ${[head, ...rows].join(', ')})`
}

const LIST_MARK = { ordered: '+', bullet: '-' }

type Images = Record<string, string | null>
type Of<K extends Block['kind']> = Extract<Block, { kind: K }>

function imageTypst(b: Of<'image'>, images: Images) {
  const path = images[b.src]
  if (path === null || path === undefined) return `#text(fill: rgb("${MUTED}"))[▣ ${escapeTypst(b.alt || b.src)}]`
  return `#figure(image(${str(path)}, width: 80%), caption: [${escapeTypst(b.alt)}])`
}

// One function for each block kind.
const TYPST: { [K in Block['kind']]: (b: Of<K>, images: Images) => string } = {
  heading: b => `${'='.repeat(Math.min(6, b.level))} ${b.num !== '' ? `§${b.num} ` : ''}${inlineTypst(b.text)}`,
  para: b => inlineTypst(b.text),
  quote: b => `#quote(block: true)[${inlineTypst(b.text)}]`,
  rule: () => `#line(length: 100%, stroke: 0.5pt + rgb("${TRACK}"))`,
  table: b => tableTypst(b),
  list: b => b.items.map(i => `${'  '.repeat(i.depth)}${b.ordered ? LIST_MARK.ordered : LIST_MARK.bullet} ${taskMark(i)}${inlineTypst(i.text)}`).join('\n'),
  code: b => `${fenceFor(b.source)}${b.lang}\n${b.source}\n${fenceFor(b.source)}`,
  image: imageTypst,
}

/** One non-diagram block as Typst markup; `images` maps a `src` to an absolute path, or null. */
export function blockTypst(b: Block, images: Images): string {
  return (TYPST[b.kind] as (b: Block, images: Images) => string)(b, images)
}

/** A fence the text diagrams draw: it stays out of the picture. */
export const isDiagram = (b: Block) =>
  b.kind === 'code' && ((b.lang === 'mermaid' && (parseFlow(b.source) !== null || parseGantt(b.source) !== null)) || (b.lang === 'shark-zones' && parseZones(b.source) !== null))

/** The document as typeset parts and diagram blocks, in order; each part has the preamble. */
export function toSegments(blocks: Block[], widthPt: number, images: Record<string, string | null>): Segment[] {
  const out: Segment[] = []
  let part: string[] = []
  const flush = () => {
    if (part.length > 0) out.push({ kind: 'typst', source: preamble(widthPt) + part.join('\n\n') + '\n' })
    part = []
  }
  for (const b of blocks) {
    if (isDiagram(b)) {
      flush()
      out.push({ kind: 'block', block: b })
    } else part.push(blockTypst(b, images))
  }
  flush()
  return out
}

/** A short, stable name for a source (the cache key of its picture). */
export const hashOf = (s: string) => {
  let h = 5381
  for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return `${h.toString(16)}-${s.length.toString(16)}`
}
