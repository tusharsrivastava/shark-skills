import type { Board, Question } from '../../types'
/** A shell command that runs the decisions script, so the store may have changed. */
export const touchesStore = (command: string) => /\bdecisions\.mjs\b/.test(command)

/** The format of an id that the kit's `decisions.mjs` makes: `D-<date>-<4 hex>`. */
const STORE_ID = /^D-\d{8}-[0-9a-f]{4}$/

/** The questions in `decisions.mjs list --open --json` output; none for output that is not that list. */
export function storeQuestions(json: string): Question[] {
  try {
    const list: unknown = JSON.parse(json)
    if (!Array.isArray(list)) return []
    return list
      .filter((d): d is { id: string; question: string; status: string; recommend?: string } => typeof d?.id === 'string' && STORE_ID.test(d.id) && typeof d?.question === 'string')
      .map(d => ({ id: d.id, text: d.question, isDefault: d.status === 'default', ...(d.recommend ? { recommend: d.recommend } : {}) }))
  } catch {
    return []
  }
}

// The handoff file's Next items and Queue from the kit (`health.mjs handoff --json`), or null without one. The
// kit owns the handoff format; the pane parsed the file itself before (owner decision 2026-11-29).
export function handoffOf(json: string): { path: string; next: string[]; queue: number; queued: string[]; backlog: string[] } | null {
  try {
    const h = (JSON.parse(json) as { handoff?: unknown }).handoff as { path?: unknown; next?: unknown; queue?: unknown; queued?: unknown; backlog?: unknown } | null | undefined
    if (h === null || h === undefined || typeof h.path !== 'string' || !Array.isArray(h.next) || typeof h.queue !== 'number') return null
    const texts = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string') : [])
    return { path: h.path, next: texts(h.next), queue: h.queue, queued: texts(h.queued), backlog: texts(h.backlog) }
  } catch {
    return null
  }
}

// From the settings: the docked width, and whether the board opens at start.
// The `layout` setting: auto (the terminal's share; framed docked, summary
// inline), compact (52 columns), wide (72), mini (40, the summary without frames).
export type Layout = 'auto' | 'compact' | 'wide' | 'mini'
export const LAYOUT_COLUMNS: Record<Layout, number | undefined> = { auto: undefined, compact: 52, wide: 72, mini: 40 }

/** An item of the handoff file: the current one (the first of Next), one that comes next, or one of the Backlog. */
export type TodoItem = { text: string; kind: 'current' | 'next' | 'backlog' }

// The Waiting prompts (owner, 2026-11-29): a click asks Claude to explain the
// question; `a` adds the answer line. Each goes after what the box holds.
export const explainLine = (q: Question) => `Explain decision ${q.id} (${q.text}): the options, the trade-offs and your recommendation.`
/** The `e` key: every open question explained at once, numbered so that the person can answer by number. */
export const explainAllLine = (qs: readonly Question[]) => {
  const ids = qs.map(q => q.id).join(', ')
  const which = qs.length === 1 ? `the open question (${ids})` : `the ${qs.length} open questions (${ids})`
  return `Explain ${which} of the decisions store. For each, with a number: what it decides and why it is open, the options, the trade-offs, your recommendation, and what happens if I do not answer. End with one line that shows how I can answer all by number.`
}
/** The Todo key: a line that asks Claude to start an item of the handoff file. */
export const startLine = (text: string) => `Start this item: ${text}`
/** The Todo items: the handoff Next; its first item is the current one. */
export const todoOf = (b: Board): TodoItem[] => b.next.map((text, i) => ({ text, kind: i === 0 ? 'current' : 'next' }))
/** The Backlog items; a board stored without a backlog has none. */
export const backlogOf = (b: Board): TodoItem[] => (b.backlog ?? []).map(text => ({ text, kind: 'backlog' }))
export const answerLine = (q: Question) => `Answer to decision ${q.id} (${q.text}): `
/** `line` as it is added to a box that holds `box`: on a new line when the box has text. */
export const appended = (box: string, line: string) => (box.trim() === '' || box.endsWith('\n') ? line : `\n${line}`)

export type Section = 'waiting' | 'health' | 'lanes' | 'session'
export const DEFAULT_SECTIONS: Section[] = ['session', 'health', 'waiting']

export const parseSections = (value: string): Section[] => {
  const known: Section[] = ['waiting', 'health', 'lanes', 'session']
  const picked = value
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter((s): s is Section => (known as string[]).includes(s))
  return picked.length > 0 ? [...new Set(picked)] : DEFAULT_SECTIONS
}

// The dock's layout, like split panes in an IDE: framed blocks when docked
// (not mini), in the order of the setting; Session keeps its content height; the other blocks
// share the rest 1:1 (the first takes the odd row); Health keeps its content height until graded.
export type LayoutInput = {
  placement: string
  layout: Layout
  sections: Section[]
  hasHandoff: boolean
  hasGrades: boolean
  bodyRows: number
}
const HEADER_ROWS = 3 // sentence, legend, line
const UNGRADED_HEALTH_ROWS = 8 // frame, header, rule, one line, live line, rule, footer
const GROWING_MIN_ROWS = 8 // frame, header, rule, two rows, rule, footer

// The blocks of a short pane, in the order of the setting: a block that fits is drawn whole, when one line stays for each
// block after it; the others are one line with their name and state.
function wholeBlocks(order: Section[], room: number, rowsOf: (name: Section) => number): Section[] {
  let left = room
  return order.filter((name, i) => {
    const isWhole = rowsOf(name) + (order.length - i - 1) <= left
    left -= isWhole ? rowsOf(name) : 1
    return isWhole
  })
}

export function layoutOf(d: LayoutInput) {
  const isDock = d.placement === 'dock' && d.layout !== 'mini'
  const order = d.sections
  // The rows of a block that keeps its content height; null for one that grows. Session: frame, header + rule, rows[, next].
  const ownRows = (name: Section) =>
    name === 'session' ? 2 + 2 + 3 + (d.hasHandoff ? 1 : 0) : name === 'health' && !d.hasGrades ? UNGRADED_HEALTH_ROWS : null
  const body = d.bodyRows - HEADER_ROWS
  const whole = isDock ? wholeBlocks(order, body, name => ownRows(name) ?? GROWING_MIN_ROWS) : order
  const isCompact = (name: Section) => !whole.includes(name)
  const growing = whole.filter(name => ownRows(name) === null)
  const fixedRows = order.reduce((rows, name) => rows + (isCompact(name) ? 1 : (ownRows(name) ?? 0)), 0)
  const room = body - fixedRows
  const share = growing.length > 0 ? Math.floor(room / growing.length) : 0
  // Math.floor leaves room % n rows; the first growing block takes them, so no empty row stays at the bottom.
  const extra = growing.length > 0 && share * growing.length < room ? room - share * growing.length : 0
  const heightOf = (name: Section) => (isDock && growing.includes(name) ? share + (name === growing[0] ? extra : 0) : undefined)
  // The host's row count and a block's real height can differ by a row; the last block takes the slack.
  const growsOf = (name: Section) => isDock && name === growing.at(-1)
  const rowsUsed = HEADER_ROWS + fixedRows + growing.reduce((rows, name) => rows + (heightOf(name) ?? 0), 0)
  return { isDock, order, heightOf, growsOf, isCompact, rowsUsed }
}
