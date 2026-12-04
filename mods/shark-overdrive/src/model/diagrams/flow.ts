/**
 * A Mermaid flowchart subset: `flowchart TD|LR` or `graph TD`.
 * Nodes: `A`, `A[text]`, `A(text)`, `A((text))`, `A{text}`, `A>text]`.
 * Edges: `-->`, `---`, `-.->`, `==>`, with `|label|` or `-- label -->`. Chains `A --> B --> C` and groups `A & B --> C` work.
 * Colours: `classDef`, `class`, `style` and `A:::name` give a node its `fill`, `stroke` and `color` (hex only).
 * The reader skips linkStyle, subgraph and comment lines.
 */

export type FlowNode = { id: string; label: string; shape: 'box' | 'round' | 'circle' | 'diamond' | 'flag' }
export type FlowEdge = { from: string; to: string; label: string }
export type FlowStyle = { fill?: string; stroke?: string; color?: string }
export type Flow = { direction: string; nodes: FlowNode[]; edges: FlowEdge[]; styles: Record<string, FlowStyle> }

const HEADER = /^(flowchart|graph)\b\s*(TD|TB|BT|LR|RL)?/i
const SKIP = /^(%%|linkStyle\b|subgraph\b|end\b|click\b|direction\b)/
const CLASS_DEF = /^classDef\s+([\w,-]+)\s+(.+)$/
const CLASS = /^class\s+([\w,-]+)\s+([\w-]+)$/
const STYLE = /^style\s+([\w-]+)\s+(.+)$/
const SHORTHAND = /:::([\w-]+)\s*$/
const STYLE_KEYS = ['fill', 'stroke', 'color'] as const

/** A `#rgb` or `#rrggbb` colour as lower-case `#rrggbb`; null for any other value. */
function hexOf(value: string): string | null {
  const v = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(v)) return v
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${[...v.slice(1)].map(c => c + c).join('')}`
  return null
}

/** The fill, stroke and color of a `fill:#fff,stroke:#000` list. Other keys and values are ignored. */
function styleOf(list: string): FlowStyle {
  const style: FlowStyle = {}
  for (const pair of list.replace(/;$/, '').split(',')) {
    const [key, value] = pair.split(':').map(x => x.trim())
    const hex = hexOf(value ?? '')
    if (hex !== null && (STYLE_KEYS as readonly string[]).includes(key ?? '')) style[key as (typeof STYLE_KEYS)[number]] = hex
  }
  return style
}
const OP = /\s*(?:-->|==>|-\.->|---)\s*/
const NODE = /^([A-Za-z_][\w-]*)\s*(?:\[\[?("[^"]*"|[^\]]*?)\]?\]|\(\(("[^"]*"|[^)]*)\)\)|\(("[^"]*"|[^)]*)\)|\{("[^"]*"|[^}]*)\}|>("[^"]*"|[^\]]*)\])?\s*$/

/** The label text: quotes off, and each `<br/>` line break a space, because a node draws on one line. */
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/\s*<br\s*\/?>\s*/gi, ' ')

function shapeOf(m: RegExpExecArray): FlowNode['shape'] {
  if (m[3] !== undefined) return 'circle'
  if (m[4] !== undefined) return 'round'
  if (m[5] !== undefined) return 'diamond'
  if (m[6] !== undefined) return 'flag'
  return 'box'
}

function nodeOf(token: string): FlowNode | null {
  const m = NODE.exec(token.trim().replace(SHORTHAND, ''))
  if (m === null) return null
  const id = m[1] ?? ''
  const label = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? id
  return { id, label: unquote(label), shape: shapeOf(m) }
}

/** One statement: a chain of node groups joined by edges. Null when it is not one. */
function statement(line: string): { groups: FlowNode[][]; labels: string[] } | null {
  const withPipeLabels = line
    .replace(/--\s+([^>|-][^>]*?)\s+-->/g, '-->|$1|')
    .replace(/-\.\s+(.+?)\s+\.->/g, '-.->|$1|')
    .replace(/==\s+([^=>][^>]*?)\s+==>/g, '==>|$1|')
  const labels: string[] = []
  const groups: FlowNode[][] = []
  for (const [i, raw] of withPipeLabels.split(OP).entries()) {
    const lab = /^\|([^|]*)\|\s*/.exec(raw)
    if (i > 0) labels.push(lab === null ? '' : unquote(lab[1] ?? ''))
    const part = lab === null ? raw : raw.slice(lab[0].length)
    const group = part.split('&').map(nodeOf)
    if (group.some(n => n === null)) return null
    groups.push(group as FlowNode[])
  }
  return { groups, labels }
}

/** The style lines of a flowchart, collected before they are merged for each node. */
type StyleBook = { defs: Map<string, FlowStyle>; classes: Map<string, string[]>; own: Map<string, FlowStyle> }

const addClass = (book: StyleBook, id: string, name: string) => book.classes.set(id, [...(book.classes.get(id) ?? []), name])
const addStyle = (map: Map<string, FlowStyle>, key: string, list: string) => map.set(key, { ...map.get(key), ...styleOf(list) })

const STYLE_RULES: [RegExp, (book: StyleBook, names: string, value: string) => void][] = [
  [CLASS_DEF, (book, names, list) => names.split(',').forEach(name => addStyle(book.defs, name, list))],
  [CLASS, (book, ids, name) => ids.split(',').forEach(id => addClass(book, id, name))],
  [STYLE, (book, id, list) => addStyle(book.own, id, list)],
]

/** Reads a `classDef`, `class` or `style` line into the book. False when the line is none of these. */
function readStyleLine(line: string, book: StyleBook): boolean {
  for (const [pattern, apply] of STYLE_RULES) {
    const m = pattern.exec(line)
    if (m !== null) {
      apply(book, m[1] ?? '', m[2] ?? '')
      return true
    }
  }
  return false
}

/** Adds the class of each `A:::name` node in a statement line. */
function readShorthand(line: string, book: StyleBook) {
  for (const token of line.split(/\s*(?:-->|==>|-\.->|---|&)\s*/)) {
    const node = token.replace(/^\|[^|]*\|\s*/, '').trim()
    const short = SHORTHAND.exec(node)
    const id = /^[A-Za-z_][\w-]*/.exec(node)?.[0]
    if (short !== null && id !== undefined) addClass(book, id, short[1] ?? '')
  }
}

/** The style of each node that has one: `classDef default`, then each class in order, then its own `style`. */
function stylesOf(ids: Iterable<string>, book: StyleBook): Record<string, FlowStyle> {
  const styles: Record<string, FlowStyle> = {}
  for (const id of ids) {
    const parts = [book.defs.get('default'), ...(book.classes.get(id) ?? []).map(c => book.defs.get(c)), book.own.get(id)]
    const style = Object.assign({}, ...parts.filter(x => x !== undefined)) as FlowStyle
    if (Object.keys(style).length > 0) styles[id] = style
  }
  return styles
}

/** Reads a flowchart. Gives null when the source is not a flowchart, or a line cannot be read. */
export function parseFlow(source: string): Flow | null {
  const lines = source.split('\n').map(l => l.trim()).filter(l => l !== '')
  const head = HEADER.exec(lines[0] ?? '')
  if (head === null) return null
  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const book: StyleBook = { defs: new Map(), classes: new Map(), own: new Map() }
  const keep = (n: FlowNode) => {
    const old = nodes.get(n.id)
    if (old === undefined || (old.label === old.id && n.label !== n.id)) nodes.set(n.id, n)
  }
  for (const line of lines.slice(1)) {
    if (SKIP.test(line) || readStyleLine(line, book)) continue
    const st = statement(line.replace(/;$/, ''))
    if (st === null) return null
    readShorthand(line, book)
    st.groups.flat().forEach(keep)
    st.groups.slice(1).forEach((to, i) => {
      for (const a of st.groups[i] ?? []) for (const b of to) edges.push({ from: a.id, to: b.id, label: st.labels[i] ?? '' })
    })
  }
  if (nodes.size === 0) return null
  return { direction: (head[2] ?? 'TD').toUpperCase(), nodes: [...nodes.values()], edges, styles: stylesOf(nodes.keys(), book) }
}

/** One pass: each pushing edge puts its target one below its source. True when a depth changed. */
function relax(edges: FlowEdge[], depth: Map<string, number>, limit: number) {
  let changed = false
  for (const e of edges) {
    const next = (depth.get(e.from) ?? 0) + 1
    if (next > (depth.get(e.to) ?? 0) && next < limit) {
      depth.set(e.to, next)
      changed = true
    }
  }
  return changed
}

/** Layers top-down: each node one below its deepest parent. An edge that closes a cycle does not push. */
export function layersOf(flow: Flow): FlowNode[][] {
  const index = new Map(flow.nodes.map((n, i) => [n.id, i]))
  const isBack = (e: FlowEdge) => (index.get(e.to) ?? 0) <= (index.get(e.from) ?? 0) && flow.edges.some(x => x.from === e.to && x.to === e.from)
  const pushing = flow.edges.filter(e => !isBack(e))
  const depth = new Map<string, number>(flow.nodes.map(n => [n.id, 0]))
  let rounds = 0
  while (rounds < flow.nodes.length && relax(pushing, depth, flow.nodes.length)) rounds += 1
  const layers: FlowNode[][] = []
  for (const n of flow.nodes) (layers[depth.get(n.id) ?? 0] ??= []).push(n)
  return layers.filter(l => l !== undefined && l.length > 0)
}
