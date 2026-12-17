/** Pure rules of the board: decision questions, handoff items, prompt lines, sections and the dock layout. */
import type { Board, Question, Ship, TaskItem, TaskItems } from '../../types'

/** Tells whether a shell command runs the decisions or the tasks script, so a store can have changed. */
export const touchesStore = (command: string) => /\b(decisions|tasks)\.mjs\b/.test(command)

/**
 * Reads the handoff file's Next items and Queue from `health.mjs handoff --json`, and gives null without a handoff.
 * The kit owns the handoff format (owner decision 2026-11-29).
 */
export function handoffOf(json: string): { path: string; next: string[]; queue: number; queued: string[]; backlog: string[]; ship: Ship | null; items?: TaskItems } | null {
  try {
    const parsed = JSON.parse(json) as { handoff?: unknown; ship?: unknown }
    const h = parsed.handoff as { path?: unknown; next?: unknown; queue?: unknown; queued?: unknown; backlog?: unknown; items?: unknown } | null | undefined
    if (h === null || h === undefined || typeof h.path !== 'string' || !Array.isArray(h.next) || typeof h.queue !== 'number') return null
    const texts = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string') : [])
    const items = itemsOf(h.items)
    return { path: h.path, next: texts(h.next), queue: h.queue, queued: texts(h.queued), backlog: texts(h.backlog), ship: shipOf(parsed.ship), ...(items ? { items } : {}) }
  } catch {
    return null
  }
}

const isTaskItem = (v: unknown): v is TaskItem => {
  const t = v as Partial<TaskItem> | null
  return t !== null && typeof t === 'object' && typeof t.id === 'string' && typeof t.text === 'string' && typeof t.started === 'boolean'
}

/** The task items of a kit that sends them in the expected shape, else null. */
function itemsOf(value: unknown): TaskItems | null {
  const v = value as Record<string, unknown> | null | undefined
  if (v === null || typeof v !== 'object') return null
  const listOf = (key: string): TaskItem[] | null => (Array.isArray(v[key]) && (v[key] as unknown[]).every(isTaskItem) ? (v[key] as TaskItem[]) : null)
  const [next, queue, backlog] = [listOf('next'), listOf('queue'), listOf('backlog')]
  return next && queue && backlog ? { next, queue, backlog } : null
}

const SHIP_STATES = ['shipped', 'shippable', 'not-ready', 'not-pushed', 'not-pulled']

/** The kit's ship answer when it has the expected shape, else null. */
function shipOf(value: unknown): Ship | null {
  const s = value as { state?: unknown; shipped?: unknown; repositories?: unknown } | null | undefined
  if (s === null || s === undefined) return null
  if (s.state === 'multi-repo') return Array.isArray(s.repositories) ? (s as Ship) : null
  return SHIP_STATES.includes(String(s.state)) && typeof s.shipped === 'string' ? (s as Ship) : null
}

/** The `layout` setting: auto uses the terminal's share, compact 52 columns, wide 72, mini 40 without frames. */
export type Layout = 'auto' | 'compact' | 'wide' | 'mini'
export const LAYOUT_COLUMNS: Record<Layout, number | undefined> = { auto: undefined, compact: 52, wide: 72, mini: 40 }

/** An item of the handoff: a current (started) one, a next one, or one of the Backlog; with its id when the task store gives one. */
export type TodoItem = { id?: string; text: string; kind: 'current' | 'next' | 'backlog' }

/** The prompt that asks Claude to explain one open question (owner decision 2026-11-29). */
export const explainLine = (q: Question) => `Explain decision ${q.id} (${q.text}): the options, the trade-offs and your recommendation.`
/** The `e` key prompt: explains every open question at once, numbered so that the person can answer by number. */
export const explainAllLine = (qs: readonly Question[]) => {
  const ids = qs.map(q => q.id).join(', ')
  const which = qs.length === 1 ? `the open question (${ids})` : `the ${qs.length} open questions (${ids})`
  return `Explain ${which} of the decisions store. For each, with a number: what it decides and why it is open, the options, the trade-offs, your recommendation, and what happens if I do not answer. End with one line that shows how I can answer all by number.`
}
/** The ship row prompt: asks Claude why the release is or is not ready, item by item, so that the person can override a judgement. */
export const shipLine = (ship: Ship, rowText: string) =>
  ship.state === 'multi-repo'
    ? `Show the ship status of each repository of this workspace (${ship.repositories.join(', ')}): run health.mjs ship --json in each, one line each, then say why each one that is not ready is not. For missing features, list each item with its judgement (blocks, later, or not judged) and the reason. End with one line that shows how I can override a judgement.`
    : `Explain the ship status (${rowText}): run health.mjs ship --json, then say why each factor holds. For missing features, list each item with its judgement (blocks, later, or not judged) and the reason. End with one line that shows how I can override a judgement.`
/** The Todo key prompt: asks Claude to start an item, by its id when it has one. */
export const startLine = (item: TodoItem) => (item.id ? `Start item ${item.id}: ${item.text}` : `Start this item: ${item.text}`)
/**
 * Gives the Todo items. With task store items, each started item is current; without them, the first of Next is.
 */
export const todoOf = (b: Board): TodoItem[] =>
  b.items
    ? b.items.next.map(t => ({ id: t.id, text: t.text, kind: t.started ? 'current' : 'next' }))
    : b.next.map((text, i) => ({ text, kind: i === 0 ? 'current' : 'next' }))
/** Gives the Backlog items, and none for a board stored without a backlog. */
export const backlogOf = (b: Board): TodoItem[] =>
  b.items ? b.items.backlog.map(t => ({ id: t.id, text: t.text, kind: 'backlog' })) : (b.backlog ?? []).map(text => ({ text, kind: 'backlog' }))
/** The `a` key prompt: the start of the answer line to one open question. */
export const answerLine = (q: Question) => `Answer to decision ${q.id} (${q.text}): `
/** Adds `line` to the text of a box, on a new line when the box has text. */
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

type LayoutInput = {
  placement: string
  layout: Layout
  sections: Section[]
  hasHandoff: boolean
  hasGrades: boolean
  bodyRows: number
}
const HEADER_ROWS = 3
const UNGRADED_HEALTH_ROWS = 8
const GROWING_MIN_ROWS = 8

function wholeBlocks(order: Section[], room: number, rowsOf: (name: Section) => number): Section[] {
  let left = room
  return order.filter((name, i) => {
    const isWhole = rowsOf(name) + (order.length - i - 1) <= left
    left -= isWhole ? rowsOf(name) : 1
    return isWhole
  })
}

/**
 * Lays out the dock like split panes: framed blocks in the order of the setting, unless it is mini.
 * Session and ungraded Health keep their content height. The other blocks share the rest, and the first takes the odd row.
 */
export function layoutOf(d: LayoutInput) {
  const isDock = d.placement === 'dock' && d.layout !== 'mini'
  const order = d.sections
  const ownRows = (name: Section) =>
    name === 'session' ? 2 + 2 + 3 + (d.hasHandoff ? 1 : 0) : name === 'health' && !d.hasGrades ? UNGRADED_HEALTH_ROWS : null
  const body = d.bodyRows - HEADER_ROWS
  const whole = isDock ? wholeBlocks(order, body, name => ownRows(name) ?? GROWING_MIN_ROWS) : order
  const isCompact = (name: Section) => !whole.includes(name)
  const growing = whole.filter(name => ownRows(name) === null)
  const fixedRows = order.reduce((rows, name) => rows + (isCompact(name) ? 1 : (ownRows(name) ?? 0)), 0)
  const room = body - fixedRows
  const share = growing.length > 0 ? Math.floor(room / growing.length) : 0
  const leftoverRows = growing.length > 0 && share * growing.length < room ? room - share * growing.length : 0
  const heightOf = (name: Section) => (isDock && growing.includes(name) ? share + (name === growing[0] ? leftoverRows : 0) : undefined)
  const growsOf = (name: Section) => isDock && name === growing.at(-1)
  const rowsUsed = HEADER_ROWS + fixedRows + growing.reduce((rows, name) => rows + (heightOf(name) ?? 0), 0)
  return { isDock, order, heightOf, growsOf, isCompact, rowsUsed }
}
