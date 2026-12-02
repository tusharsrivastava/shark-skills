import type { RenderChildren, RenderElement } from 'claude-code'

import { drawFlow, drawTimeline, drawZones } from '../diagrams'
import { parseFlow } from '../../model/diagrams/flow'
import { parseGantt } from '../../model/diagrams/gantt'
import { parseZones } from '../../model/diagrams/zones'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, GREEN, MUTED, SEPARATOR, STEEL, VIOLET } from '../../ui/palette'
import type { El } from '../../ui/panel'
import { rule, table } from '../../ui/panel'
import type { Block, Section, Span } from '../../model/markdown'
import { spansOf } from '../../model/markdown'
import type { TypesetPart } from '../../features/reader/typeset-run'
import { rowsFor, type PngInfo } from '../../../hooks/reader/png'
import { langOf, tokens, type Token } from '../../model/highlight'

// Draws a parsed Markdown document as one transcript row: a header (path,
// title, size), the sections at a glance, then each block. Pure: no `$`.

function inline(el: El, text: string, key: string): RenderChildren {
  const { Text } = el
  const style = (s: Span, i: number) => {
    if (s.style === 'bold') return <Text key={`${key}-${i}`} weight="bold">{s.text}</Text>
    if (s.style === 'italic') return <Text key={`${key}-${i}`} italic>{s.text}</Text>
    if (s.style === 'code') return <Text key={`${key}-${i}`} color={AMBER}>{s.text}</Text>
    if (s.style === 'link') return <Text key={`${key}-${i}`} color={ACCENT} underline>{s.text}</Text>
    return <Text key={`${key}-${i}`}>{s.text}</Text>
  }
  return <Text key={key}>{spansOf(text).map(style)}</Text>
}

// The heading scale, as far as text allows: H1 a full-width inverse bar, H2 a
// bold accent line over a rule, H3 a bold marker line, deeper a dim bold line.
function heading(el: El, b: Extract<Block, { kind: 'heading' }>, key: string, width: number): RenderChildren {
  const { Box, Text } = el
  const label = b.num !== '' ? `§${b.num}  ${b.text}` : b.text
  if (b.level === 1) {
    return (
      <Box key={key} marginTop={1}>
        <Text weight="bold" inverse color={ACCENT}>{` ${label} `.padEnd(Math.max(label.length + 2, width))}</Text>
      </Box>
    )
  }
  if (b.level === 2) {
    return (
      <Box key={key} flexDirection="column" marginTop={1}>
        <Text weight="bold" color={ACCENT}>{label.toUpperCase()}</Text>
        <Text color={ACCENT} wrap="truncate-end">{'━'.repeat(Math.max(4, Math.min(width, label.length + 8)))}</Text>
      </Box>
    )
  }
  if (b.level === 3) {
    return (
      <Box key={key} marginTop={1}>
        <Text weight="bold" color={STEEL}>{`▸ ${label}`}</Text>
      </Box>
    )
  }
  return (
    <Box key={key}>
      <Text weight="bold" dimColor>{label}</Text>
    </Box>
  )
}

function marker(I: Icons, b: Extract<Block, { kind: 'list' }>, item: { task: boolean | null }, i: number) {
  if (item.task === true) return { text: `${I.done} `, colour: GREEN }
  if (item.task === false) return { text: `${I.todo} `, colour: MUTED }
  return { text: b.ordered ? `${i + 1}. ` : '• ', colour: MUTED }
}

function list(el: El, I: Icons, b: Extract<Block, { kind: 'list' }>, key: string): RenderChildren {
  const { Box, Text } = el
  return (
    <Box key={key} flexDirection="column">
      {b.items.map((item, i) => {
        const m = marker(I, b, item, i)
        return (
          <Box key={`${key}-${i}`} flexDirection="row" paddingLeft={item.depth * 2}>
            <Text color={m.colour}>{m.text}</Text>
            {item.task === true ? <Text dimColor>{item.text}</Text> : inline(el, item.text, `${key}-${i}-t`)}
          </Box>
        )
      })}
    </Box>
  )
}

// Code colours: the theme's code roles.
const TOKEN_COLOUR: Record<Token['kind'], string | undefined> = { plain: STEEL, keyword: ACCENT, string: GREEN, number: VIOLET, comment: MUTED }

function codeLines(el: El, source: string, lang: string, key: string): RenderChildren {
  const { Text } = el
  return source.split('\n').map((line, i) => (
    <Text key={`${key}-${i}`} wrap="truncate-end">
      {line === '' ? ' ' : tokens(line, lang).map((t, j) => (
        <Text key={`${key}-${i}-${j}`} color={TOKEN_COLOUR[t.kind]} italic={t.kind === 'comment'}>{t.text}</Text>
      ))}
    </Text>
  ))
}

/** Diagram fences go to the diagram renderer; other code in a dim frame with its language. */
function code(el: El, I: Icons, b: Extract<Block, { kind: 'code' }>, key: string, width: number): RenderChildren {
  const { Box, Text } = el
  const flow = b.lang === 'mermaid' ? parseFlow(b.source) : null
  if (flow !== null) return <Box key={key}>{drawFlow(el, I, flow, width)}</Box>
  const timeline = b.lang === 'mermaid' ? parseGantt(b.source) : null
  if (timeline !== null) return <Box key={key}>{drawTimeline(el, timeline, width)}</Box>
  const zones = b.lang === 'shark-zones' ? parseZones(b.source) : null
  if (zones !== null) return <Box key={key}>{drawZones(el, I, zones, width)}</Box>
  const known = langOf(b.lang) !== null
  return (
    <Box key={key} flexDirection="column" borderStyle="round" borderColor={SEPARATOR} paddingX={1}>
      {b.lang !== '' ? <Text dimColor>{`${I.code} ${b.lang}${known ? '' : '  (plain)'}`}</Text> : null}
      {codeLines(el, b.source, b.lang, `${key}-code`)}
    </Box>
  )
}

function mdTable(el: El, b: Extract<Block, { kind: 'table' }>, key: string, width: number): RenderChildren {
  const { Text } = el
  const n = b.header.length
  const longest = (i: number) => Math.max(b.header[i]?.length ?? 0, ...b.rows.map(r => (r[i] ?? '').length))
  // Fixed widths for every column but the last, which takes the rest.
  const columns = b.header.map((h, i) => (i === n - 1 ? { title: h } : { title: h, width: Math.min(Math.max(6, longest(i) + 2), Math.floor(width / n) + 6) }))
  const rows = b.rows.map((r, i) => b.header.map((_, j) => <Text key={`${key}-${i}-${j}`} wrap="truncate-end">{(r[j] ?? '').replace(/`/g, '')}</Text>))
  return table(el, key, columns, rows, { colour: ACCENT, width })
}

/** What the hook found for an image: a local PNG with its pixel size, or null (alt text only). */
export type ImageInfo = PngInfo

function image(el: El, I: Icons, b: Extract<Block, { kind: 'image' }>, info: ImageInfo, key: string, width: number): RenderChildren {
  const { Box, Text, Image } = el as El & { Image?: any }
  const label = `${I.image} ${b.alt !== '' ? b.alt : b.src}`
  if (info === null || Image === undefined) return <Text key={key} dimColor>{label}</Text>
  // A terminal cell is about twice as tall as wide.
  const columns = Math.max(8, Math.min(width, 80, Math.round(info.width / 8)))
  const rows = Math.max(2, Math.min(40, Math.round((columns * info.height) / info.width / 2)))
  return (
    <Box key={key} flexDirection="column" marginY={1}>
      <Image source={info.source} columns={columns} rows={rows} alt={label} />
      {b.alt !== '' ? <Text dimColor italic>{b.alt}</Text> : null}
    </Box>
  )
}

// What every block draw needs besides the block itself.
type Ctx = { el: El; I: Icons; width: number; images: Record<string, ImageInfo> }

function block(c: Ctx, b: Block, i: number): RenderChildren {
  const { el, I, width, images } = c
  const { Box, Text } = el
  const key = `b-${i}`
  if (b.kind === 'heading') return heading(el, b, key, width)
  if (b.kind === 'list') return list(el, I, b, key)
  if (b.kind === 'image') return image(el, I, b, images[b.src] ?? null, key, width)
  if (b.kind === 'code') return code(el, I, b, key, width)
  if (b.kind === 'table') return <Box key={key} marginY={1}>{mdTable(el, b, key, width)}</Box>
  if (b.kind === 'rule') return rule(el, key, width)
  if (b.kind === 'quote') {
    return (
      <Box key={key} flexDirection="row">
        <Text color={MUTED}>│ </Text>
        <Text italic color={STEEL}>{b.text}</Text>
      </Box>
    )
  }
  return <Box key={key} marginTop={0}>{inline(el, b.text, key)}</Box>
}

/** The sections at a glance: the top-level ones, in one wrapped line. */
/** The sections at a glance: the top-level ones, in one wrapped line. A section without a number shows its title only. */
function contents(el: El, sections: Section[]): RenderChildren {
  const { Text } = el
  const topLevel = Math.min(...sections.map(s => s.level))
  const top = sections.filter(s => s.level === topLevel)
  if (top.length === 0) return null
  return (
    <Text key="toc" wrap="wrap">
      {top.map((s, i) => (
        <Text key={`toc-${i}`}>
          {s.num !== '' ? <Text color={ACCENT}>{`§${s.num} `}</Text> : null}
          <Text dimColor>{`${s.title}${i < top.length - 1 ? '   ' : ''}`}</Text>
        </Text>
      ))}
    </Text>
  )
}

export type DocView = {
  path: string
  title: string
  blocks: Block[]
  sections: Section[]
  words: number
  images: Record<string, ImageInfo>
  typeset: TypesetPart[] | null // pictures and diagram blocks; null: the text reader
}

/** The typeset body: each picture over the full width, diagram blocks drawn as text between. */
function typesetBody(c: Ctx, parts: TypesetPart[]): RenderChildren {
  const { Image } = c.el as El & { Image?: any }
  return parts.map((p, i) => {
    if (p.kind === 'block') return block(c, p.block, i)
    if (Image === undefined) return null
    return <Image key={`page-${i}`} source={p.source} columns={c.width} rows={rowsFor(c.width, p)} alt={`page ${i + 1} of the document`} />
  })
}

export function drawDoc(el: El, I: Icons, d: DocView, width: number): RenderElement {
  const { Box, Text } = el
  // The title is in the header; a leading H1 is not drawn twice.
  const body = d.blocks[0]?.kind === 'heading' && d.blocks[0].level === 1 && d.title !== '' ? d.blocks.slice(1) : d.blocks
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={GREEN} paddingX={1} marginY={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text weight="bold" color={GREEN} wrap="truncate-end">{`${I.next} ${d.title !== '' ? d.title : d.path}`}</Text>
        <Text dimColor>{`${d.sections.length} sections · ${d.words} words`}</Text>
      </Box>
      <Text dimColor wrap="truncate-end">{d.path}</Text>
      {contents(el, d.sections)}
      {rule(el, 'head-rule', width)}
      {d.typeset !== null
        ? typesetBody({ el, I, width, images: d.images }, d.typeset)
        : body.map((b, i) => block({ el, I, width, images: d.images }, b, i))}
    </Box>
  )
}
