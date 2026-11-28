// A Markdown subset for reading documents (specs, plans, reports) in the
// transcript: headings, paragraphs, lists, quotes, fenced code, pipe tables and
// rules, images on a line of their own, task lists, with inline bold, italic,
// code and links. Pure functions.

export type Span = { text: string; style: 'plain' | 'bold' | 'italic' | 'code' | 'link' }
// `task`: null for a plain item, false for `[ ]`, true for `[x]`.
export type ListItem = { text: string; depth: number; task: boolean | null }
export type Block =
  | { kind: 'heading'; level: number; text: string; num: string }
  | { kind: 'para'; text: string }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; lang: string; source: string }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'image'; alt: string; src: string }
  | { kind: 'rule' }

export type Section = { num: string; title: string; level: number }

// The whole opening run counts: a ```` fence closes only on ```` or longer (CommonMark).
const FENCE = /^(`{3,}|~{3,})\s*([\w-]*)/
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const BULLET = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
// The separator row: one or more hyphens a cell, colons for alignment (GFM).
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/
const IMAGE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/
const TASK = /^\[([ xX])\]\s+/

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(c => c.trim())

/** Inline spans: **bold**, *italic* or _italic_, `code`, [text](url). */
export function spansOf(text: string): Span[] {
  const spans: Span[] = []
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)|\*([^*]+)\*|_([^_]+)_/g
  let at = 0
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > at) spans.push({ text: text.slice(at, m.index), style: 'plain' })
    if (m[1] !== undefined) spans.push({ text: m[1], style: 'bold' })
    else if (m[2] !== undefined) spans.push({ text: m[2], style: 'code' })
    else if (m[3] !== undefined) spans.push({ text: m[3], style: 'link' })
    else spans.push({ text: m[4] ?? m[5] ?? '', style: 'italic' })
    at = m.index + m[0].length
  }
  if (at < text.length) spans.push({ text: text.slice(at), style: 'plain' })
  return spans
}

type Reader = { lines: string[]; i: number }

/** The line `ahead` lines from the reader's position ('' past the end). */
const lineAt = (r: Reader, ahead = 0) => r.lines[r.i + ahead] ?? ''
const atEnd = (r: Reader) => r.i >= r.lines.length

function readFence(r: Reader, lang: string, mark: string): Block {
  const body: string[] = []
  r.i += 1
  // Closes on a line that is only a run of the same character, at least as long as the opening.
  const closes = (line: string) => new RegExp(`^${mark[0] === '~' ? '~' : '`'}{${mark.length},}\\s*$`).test(line.trim())
  while (r.i < r.lines.length && !closes(r.lines[r.i] ?? '')) body.push(r.lines[r.i++] ?? '')
  r.i += 1
  return { kind: 'code', lang: lang.toLowerCase(), source: body.join('\n') }
}

function readTable(r: Reader): Block {
  const header = cellsOf(r.lines[r.i] ?? '')
  r.i += 1
  const rows: string[][] = []
  while (r.i < r.lines.length && TABLE_ROW.test(r.lines[r.i] ?? '')) {
    const line = r.lines[r.i++] ?? ''
    if (!TABLE_RULE.test(line)) rows.push(cellsOf(line))
  }
  return { kind: 'table', header, rows }
}

/** Indented lines that are not a new item join the item above. */
function readContinuation(r: Reader, item: { text: string }) {
  while (!atEnd(r) && /^\s{2,}\S/.test(lineAt(r)) && !BULLET.test(lineAt(r))) {
    item.text += ` ${lineAt(r).trim()}`
    r.i += 1
  }
}

function readList(r: Reader): Block {
  const ordered = /\d/.test(BULLET.exec(lineAt(r))?.[2] ?? '')
  const items: ListItem[] = []
  for (let m = BULLET.exec(lineAt(r)); m !== null && !atEnd(r); m = BULLET.exec(lineAt(r))) {
    const text = m[3] ?? ''
    const task = TASK.exec(text)
    const item: ListItem = {
      text: task === null ? text : text.slice(task[0].length),
      depth: Math.floor((m[1] ?? '').length / 2),
      task: task === null ? null : task[1] !== ' ',
    }
    items.push(item)
    r.i += 1
    readContinuation(r, item)
  }
  return { kind: 'list', ordered, items }
}

const startsBlock = (line: string) =>
  line.trim() === '' || FENCE.test(line.trim()) || HEADING.test(line) || BULLET.test(line) || TABLE_ROW.test(line) || RULE.test(line) || IMAGE.test(line) || line.startsWith('>')

function readParagraph(r: Reader, prefix: '' | '>'): string {
  const parts: string[] = []
  while (r.i < r.lines.length) {
    const line = r.lines[r.i] ?? ''
    if (prefix === '>' ? !line.startsWith('>') : parts.length > 0 && startsBlock(line)) break
    parts.push(prefix === '>' ? line.replace(/^>\s?/, '') : line.trim())
    r.i += 1
  }
  return parts.join(' ').trim()
}

function readHeading(r: Reader): Block {
  const m = HEADING.exec(lineAt(r))
  r.i += 1
  return { kind: 'heading', level: (m?.[1] ?? '#').length, text: m?.[2] ?? '', num: '' }
}

function readRule(r: Reader): Block {
  r.i += 1
  return { kind: 'rule' }
}

function readImage(r: Reader): Block {
  const m = IMAGE.exec(lineAt(r))
  r.i += 1
  return { kind: 'image', alt: m?.[1] ?? '', src: m?.[2] ?? '' }
}

function readFenceAt(r: Reader): Block {
  const m = FENCE.exec(lineAt(r).trim())
  return readFence(r, m?.[2] ?? '', m?.[1] ?? '```')
}

// Each block kind: how to see it at the reader's position, and how to read it.
const RULES: [(r: Reader) => boolean, (r: Reader) => Block][] = [
  [r => FENCE.test(lineAt(r).trim()), readFenceAt],
  [r => HEADING.test(lineAt(r)), readHeading],
  [r => TABLE_ROW.test(lineAt(r)) && TABLE_RULE.test(lineAt(r, 1)), readTable],
  [r => BULLET.test(lineAt(r)), readList],
  [r => RULE.test(lineAt(r)), readRule],
  [r => IMAGE.test(lineAt(r)), readImage],
  [r => lineAt(r).startsWith('>'), r => ({ kind: 'quote', text: readParagraph(r, '>') })],
]

/** One block from the reader's position (null for a blank line); headings are numbered later. */
function readBlock(r: Reader): Block | null {
  if (lineAt(r).trim() === '') {
    r.i += 1
    return null
  }
  const rule = RULES.find(([sees]) => sees(r))
  return rule !== undefined ? rule[1](r) : { kind: 'para', text: readParagraph(r, '') }
}

/**
 * Numbers the headings: the first level that occurs after the title (a single
 * leading `#`) is §1, §2…; the next level §1.1…; deeper levels are not numbered.
 */
// A heading that numbers itself: "1. What", "2.1 Rows", "3) Data".
const OWN_NUMBER = /^(\d+(?:\.\d+)*)[.)]?\s+/

type Heading = Extract<Block, { kind: 'heading' }>

/** The headings below the title (a single leading `#`), and the level of the top ones. */
function bodyHeadings(blocks: Block[]) {
  const heads = blocks.filter((b): b is Heading => b.kind === 'heading')
  const titled = heads[0]?.level === 1 && heads.filter(h => h.level === 1).length === 1
  const body = titled ? heads.slice(1) : heads
  return { body, top: Math.min(...body.map(h => h.level)) }
}

/**
 * Numbers the headings with § numbers: the top level §1, §2…; the next §1.1….
 * The document's own numbers win: a heading that numbers itself keeps its
 * number, and when any heading of a level numbers itself, that level gets no
 * § numbers at all (an unnumbered heading there stays unnumbered). A child is
 * numbered under its parent's number, its own or a § one.
 */
function number(blocks: Block[]) {
  const { body, top } = bodyHeadings(blocks)
  const selfNumbered = [0, 1].map(d => body.some(h => h.level - top === d && OWN_NUMBER.test(h.text)))
  let parent = ''
  let topCount = 0
  let childCount = 0
  for (const h of body) {
    const depth = h.level - top
    const own = OWN_NUMBER.exec(h.text)
    if (depth === 0) {
      childCount = 0
      if (own !== null) parent = own[1] ?? ''
      else if (selfNumbered[0]) parent = ''
      else h.num = parent = `${(topCount += 1)}`
    } else if (depth === 1 && own === null && !selfNumbered[1] && parent !== '') {
      h.num = `${parent}.${(childCount += 1)}`
    }
  }
}

/** The sections of the top two levels: § or own number (or none), and the title without its own number. */
function sectionsOf(blocks: Block[]): Section[] {
  const { body, top } = bodyHeadings(blocks)
  return body
    .filter(h => h.level - top <= 1)
    .map(h => {
      const own = OWN_NUMBER.exec(h.text)
      if (h.num !== '' || own === null) return { num: h.num, title: h.text, level: h.level }
      return { num: own[1] ?? '', title: h.text.slice(own[0].length), level: h.level }
    })
}

export function parseMarkdown(source: string): { blocks: Block[]; sections: Section[]; title: string } {
  const r: Reader = { lines: source.replace(/\r\n/g, '\n').split('\n'), i: 0 }
  const blocks: Block[] = []
  while (r.i < r.lines.length) {
    const b = readBlock(r)
    if (b !== null) blocks.push(b)
  }
  number(blocks)
  const heads = blocks.filter((b): b is Extract<Block, { kind: 'heading' }> => b.kind === 'heading')
  const title = heads[0]?.level === 1 ? heads[0].text : ''
  return { blocks, sections: sectionsOf(blocks), title }
}
