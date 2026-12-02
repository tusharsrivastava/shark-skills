/**
 * The ```shark-zones fence: the debugger's property x axis board, as a Markdown table.
 * The first row names the axes. Each cell is a state:
 * `holds`, `ok` or `✓` (the property holds on that axis), `broken [cause]` or `✗` (broken, with the cause id C1),
 * `running` or `●` (a zone is being investigated), `human`, `decide` or `?` (waits for the user),
 * `-`, `none` or empty (not in a zone).
 */

export type ZoneState = 'holds' | 'broken' | 'running' | 'human' | 'none'
export type ZoneCell = { state: ZoneState; note: string }
export type Zones = { axes: string[]; rows: { property: string; cells: ZoneCell[] }[] }

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(c => c.trim())

const STATES: [ZoneState, RegExp][] = [
  ['holds', /^(holds|ok|✓)/i],
  ['broken', /^(broken|✗)/i],
  ['running', /^(running|●)/i],
  ['human', /^(human|decide|\?)/i],
]

/** Reads the text of one table cell as a state and a note. An unknown text gives the state `none`. */
export function cellOf(text: string): ZoneCell {
  const t = text.trim()
  for (const [state, word] of STATES) {
    const m = word.exec(t)
    if (m !== null) return { state, note: t.slice(m[0].length).trim() }
  }
  return { state: 'none', note: '' }
}

/** Reads a zones table. Gives null when the source has no axes or no rows. */
export function parseZones(source: string): Zones | null {
  const lines = source.split('\n').filter(l => l.trim().startsWith('|'))
  const header = lines[0]
  if (header === undefined) return null
  const axes = cellsOf(header).slice(1)
  const body = lines.slice(1).filter(l => !/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l.trim()))
  const rows = body.map(l => {
    const [property = '', ...rest] = cellsOf(l)
    return { property, cells: axes.map((_, i) => cellOf(rest[i] ?? '')) }
  })
  return axes.length === 0 || rows.length === 0 ? null : { axes, rows }
}
