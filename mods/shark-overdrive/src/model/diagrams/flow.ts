/**
 * A Mermaid flowchart subset: `flowchart TD|LR` or `graph TD`.
 * Nodes: `A`, `A[text]`, `A(text)`, `A((text))`, `A{text}`, `A>text]`.
 * Edges: `-->`, `---`, `-.->`, `==>`, with `|label|` or `-- label -->`. Chains `A --> B --> C` and groups `A & B --> C` work.
 * The reader skips classDef, style, subgraph and comment lines.
 */

export type FlowNode = { id: string; label: string; shape: 'box' | 'round' | 'circle' | 'diamond' | 'flag' }
export type FlowEdge = { from: string; to: string; label: string }
export type Flow = { direction: string; nodes: FlowNode[]; edges: FlowEdge[] }

const HEADER = /^(flowchart|graph)\b\s*(TD|TB|BT|LR|RL)?/i
const SKIP = /^(%%|classDef\b|class\b|style\b|linkStyle\b|subgraph\b|end\b|click\b|direction\b)/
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
  const m = NODE.exec(token.trim())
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

/** Reads a flowchart. Gives null when the source is not a flowchart, or a line cannot be read. */
export function parseFlow(source: string): Flow | null {
  const lines = source.split('\n').map(l => l.trim()).filter(l => l !== '')
  const head = HEADER.exec(lines[0] ?? '')
  if (head === null) return null
  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const keep = (n: FlowNode) => {
    const old = nodes.get(n.id)
    if (old === undefined || (old.label === old.id && n.label !== n.id)) nodes.set(n.id, n)
  }
  for (const line of lines.slice(1)) {
    if (SKIP.test(line)) continue
    const st = statement(line.replace(/;$/, ''))
    if (st === null) return null
    st.groups.flat().forEach(keep)
    st.groups.slice(1).forEach((to, i) => {
      for (const a of st.groups[i] ?? []) for (const b of to) edges.push({ from: a.id, to: b.id, label: st.labels[i] ?? '' })
    })
  }
  if (nodes.size === 0) return null
  return { direction: (head[2] ?? 'TD').toUpperCase(), nodes: [...nodes.values()], edges }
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
