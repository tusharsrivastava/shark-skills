// A Mermaid gantt subset for timelines (races, ordering): `section` names, and
// tasks `name : [crit|done|active,] [id,] start|after id, end|duration`. With
// `dateFormat X` (a number axis) a bare second number is the end, unless the start
// is `after x`; a number with a unit, or any other format, is a duration. Calendar
// dates are not read.

export type Task = { name: string; id: string; section: string; start: number; end: number; isCrit: boolean }
export type Timeline = { title: string; unit: string; tasks: Task[]; min: number; max: number }

const TAGS = new Set(['crit', 'done', 'active', 'milestone'])
const NUM = /^(-?\d+(?:\.\d+)?)([a-z]*)$/i
const KEYWORD = /^(title|dateFormat|axisFormat|section|excludes|todayMarker|tickInterval)\s+(.+)$/i

type Raw = { name: string; section: string; fields: string[] }
type Head = { title: string; unit: string; isNumberAxis: boolean }

/** [id, start, end-or-duration] from the fields after the tags. */
const slots = (rest: string[]) => (rest.length >= 3 ? rest : rest.length === 2 ? ['', rest[0], rest[1]] : ['', '', rest[0]])

/** The start: a number, the end of `after x`, or (no start given) the end of the task above; null while unknown. */
function startOf(field: string | undefined, byId: Map<string, Task>, prevEnd: number | null): number | null {
  const after = /^after\s+(\S+)/.exec(field ?? '')
  if (after !== null) return byId.get(after[1] ?? '')?.end ?? null
  const n = NUM.exec(field ?? '')
  return n !== null ? Number(n[1]) : prevEnd
}

// On a number axis a bare number is the end, except after `after x` (or with no
// start): there, and with a unit, it is a duration.
const isAbsoluteEnd = (endNum: RegExpExecArray, startField: string | undefined, isNumberAxis: boolean) =>
  isNumberAxis && (endNum[2] ?? '') === '' && startField !== '' && startField !== undefined && !/^after\s/.test(startField)

function taskOf(raw: Raw, byId: Map<string, Task>, prevEnd: number | null, isNumberAxis: boolean): Task | null {
  const [id, startField, endField] = slots(raw.fields.filter(f => !TAGS.has(f)))
  const start = startOf(startField, byId, prevEnd)
  const endNum = NUM.exec(endField ?? '')
  if (start === null || endNum === null) return null
  const value = Number(endNum[1])
  const end = isAbsoluteEnd(endNum, startField, isNumberAxis) ? value : start + value
  return { name: raw.name, id: id || raw.name, section: raw.section, start, end: Math.max(end, start), isCrit: raw.fields.includes('crit') }
}

/** Applies one keyword line to `head`; returns the section it opens, or null. */
function applyKeyword(head: Head, key: string, value: string): string | null {
  if (key === 'title') head.title = value
  if (key === 'dateformat') head.isNumberAxis = value.toLowerCase() === 'x'
  if (key === 'axisformat') head.unit = value.replace(/%[a-zA-Z]/g, '').trim()
  return key === 'section' ? value : null
}

const rawOf = (line: string, section: string): Raw | null => {
  const task = /^([^:]+):(.+)$/.exec(line)
  if (task === null) return null
  return { name: (task[1] ?? '').trim(), section, fields: (task[2] ?? '').split(',').map(f => f.trim()).filter(f => f !== '') }
}

/** Reads the keyword lines into `head`; returns the task lines. Null on a line it cannot read. */
function readLines(lines: string[], head: Head): Raw[] | null {
  let section = ''
  const raws: Raw[] = []
  for (const line of lines) {
    const kw = KEYWORD.exec(line)
    if (kw !== null) {
      section = applyKeyword(head, (kw[1] ?? '').toLowerCase(), (kw[2] ?? '').trim()) ?? section
      continue
    }
    const raw = rawOf(line, section)
    if (raw === null) return null
    raws.push(raw)
  }
  return raws
}

export function parseGantt(source: string): Timeline | null {
  const lines = source.split('\n').map(l => l.trim()).filter(l => l !== '' && !l.startsWith('%%'))
  if (!/^gantt\b/i.test(lines[0] ?? '')) return null
  const head: Head = { title: '', unit: '', isNumberAxis: false }
  const raws = readLines(lines.slice(1), head)
  if (raws === null || raws.length === 0) return null
  // `after x` may name a task further down (as Mermaid allows): place tasks in
  // passes until all are placed, or a pass places none (a missing or circular
  // `after`: then the source shows). A task with no start follows the one above it.
  const byId = new Map<string, Task>()
  const placed: (Task | null)[] = raws.map(() => null)
  for (let pass = 0; pass <= raws.length; pass += 1) {
    let progress = false
    raws.forEach((raw, i) => {
      if (placed[i] !== null) return
      const above = i === 0 ? 0 : (placed[i - 1]?.end ?? null)
      const t = taskOf(raw, byId, above, head.isNumberAxis)
      if (t === null) return
      placed[i] = t
      byId.set(t.id, t)
      progress = true
    })
    if (!progress) break
  }
  if (placed.some(t => t === null)) return null
  const tasks = placed as Task[]
  return { title: head.title, unit: head.unit, tasks, min: Math.min(...tasks.map(t => t.start)), max: Math.max(...tasks.map(t => t.end)) }
}

/** A task's bar on `cells` columns: its offset and length (at least one cell). */
export function barOf(t: Task, tl: Timeline, cells: number) {
  const span = Math.max(1e-9, tl.max - tl.min)
  const offset = Math.min(cells - 1, Math.round(((t.start - tl.min) / span) * cells))
  const length = Math.max(1, Math.round(((t.end - t.start) / span) * cells))
  return { offset, length: Math.min(length, cells - offset) }
}
