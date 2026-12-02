import { parseFlow, type Flow } from './flow'
import { parseGantt, type Timeline } from './gantt'
import { parseZones, type Zones } from './zones'

export type Diagram =
  | { kind: 'flow'; flow: Flow }
  | { kind: 'timeline'; timeline: Timeline }
  | { kind: 'zones'; zones: Zones }

/** Reads a code fence as a diagram: `mermaid` as a flowchart or a gantt chart, `shark-zones` as a zones table. Gives null for any other fence, or a source that does not parse. */
export function diagramOf(lang: string, source: string): Diagram | null {
  if (lang === 'mermaid') {
    const flow = parseFlow(source)
    if (flow !== null) return { kind: 'flow', flow }
    const timeline = parseGantt(source)
    return timeline === null ? null : { kind: 'timeline', timeline }
  }
  if (lang === 'shark-zones') {
    const zones = parseZones(source)
    return zones === null ? null : { kind: 'zones', zones }
  }
  return null
}
