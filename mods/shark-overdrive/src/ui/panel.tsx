import type { RenderChildren } from 'claude-code'
import { ACCENT, BASELINE, BRIGHT, HOVER, SEPARATOR } from './palette'


// The one pane pattern of the side panel. Every block is a PanelSpec: a header
// (icon, TITLE, a status word; keys and a stat on the right), an area, and an
// optional footer. panel() draws it the same way for all: a frame in the
// block's colour when docked, a thin rule under the header, nothing more.

// The surface's element constructors, as `$.ui.resolve(e)` gives them; the
// table differs per surface, and JSX only needs callables.
// biome-ignore lint: see above
export type El = { Box: any; Text: any; Button: any; Raster?: any }

/** Gives the drawing width for a viewport: `columns` less `margin`, kept between 40 and `max` (100 columns when the viewport is unknown). */
export const widthFor = (columns: number | undefined, max: number, margin: number) => Math.max(40, Math.min(max, (columns ?? 100) - margin))

export type PanelSpec = {
  key: string
  icon: string
  title: string
  status?: { text: string; colour?: string } // after the title; the block colour by default
  colour: string // frame, title and the default status colour
  hasContent: boolean // false dims the frame and the title
  keys?: RenderChildren // right side of the header: a stat and the key buttons
  area: RenderChildren
  footer?: RenderChildren
}

export type PanelFrame = {
  framed: boolean // docked: a frame and a rule; inline or mini: the summary
  focused: boolean // the block that holds the keys draws a bold frame
  width: number // the columns inside the frame
  height?: number // a fixed height when docked (the split), else the content's
  compact?: boolean // a short pane: the header line only
  grows?: boolean // takes the rows left over in the dock, so no empty row stays under the footer
}

/** A thin dull line across `columns`: the rule under a header, or between blocks. */
export function rule(el: El, key: string, columns: number): RenderChildren {
  const { Text } = el
  return (
    <Text key={key} color={SEPARATOR} wrap="truncate-end">
      {'─'.repeat(Math.max(1, columns))}
    </Text>
  )
}

/** A tab of a strip. A tab with `press` that is not open is a button, with no hotkey: the engine colours a hotkey itself, unreadable on the quiet hover. Keys follow the id, not the label. */
export type Tab = { id: string; label: string; press?: { onPress: () => void } }

const BAR = '│'
// The terminal inverts a button under the pointer, so the two colours are swapped here: grey background, bright text.
// The button needs a keyed Box of its own size: elsewhere in the row there is no inversion to undo the swap.
const QUIET_HOVER = { color: HOVER, backgroundColor: BRIGHT } as const

/** The hover of a list row: the whole row is grey while the pointer is on any part of it. `scope`: the name of the row. */
export const rowHover = (scope: string) => ({ scope, backgroundColor: HOVER })

/** The text of a list row as a button with the quiet hover; it has no hotkey, which the engine would colour itself. */
export function rowButton(el: El, d: { key: string; scope: string; label: string; weight?: 'bold'; dimColor?: boolean; onPress: () => void }): RenderChildren {
  const { Box, Button } = el
  return (
    <Box key={`${d.key}-box`} hover={rowHover(d.scope)}>
      <Button key={d.key} plain dimColor={d.dimColor === true ? true : undefined} weight={d.weight} label={d.label} hover={QUIET_HOVER} onPress={d.onPress} />
    </Box>
  )
}

/** Draws one tab: the open one in inverse text, or on a quiet background; the others dim. */
function tabOf(el: El, t: Tab, isOpen: boolean, isQuiet: boolean): RenderChildren {
  const { Box, Text, Button } = el
  return t.press !== undefined && !isOpen ? (
    <Box key={`tab-box-${t.id}`}>
      <Button key={`tab-${t.id}`} plain dimColor label={t.label} hover={QUIET_HOVER} onPress={t.press.onPress} />
    </Box>
  ) : (
    <Text key={`tab-${t.id}`} {...(isQuiet ? { backgroundColor: BASELINE, color: BRIGHT } : { inverse: isOpen, color: isOpen ? ACCENT : undefined })} dimColor={!isOpen}>
      {` ${t.label} `}
    </Text>
  )
}

/** Draws a row of tabs; with `isQuiet`, a bar stands between two tabs and the open one has a quiet background. */
export function tabStrip(el: El, key: string, tabs: Tab[], open: string, isQuiet = false): RenderChildren {
  const { Box, Text } = el
  return (
    <Box key={key} flexDirection="row" gap={1}>
      {tabs.flatMap((t, i) => [
        isQuiet && i > 0 ? <Text key={`bar-${t.id}`} color={SEPARATOR}>{BAR}</Text> : null,
        tabOf(el, t, t.id === open, isQuiet && t.id === open),
      ])}
    </Box>
  )
}

function header(el: El, spec: PanelSpec): RenderChildren {
  const { Box, Text } = el
  const status = spec.status
  return (
    // The title and status shrink and are cut at the end; the keys keep their width and one space before them.
    // Seen 2026-11-29: "C · 2 failing tests" ran into "d: details" with no space.
    <Box key="header" flexDirection="row" justifyContent="space-between" flexShrink={0}>
      <Box flexGrow={1} flexShrink={1} overflow="hidden">
        <Text wrap="truncate-end">
          <Text weight="bold" color={spec.colour} dimColor={!spec.hasContent}>{`${spec.icon} ${spec.title}`}</Text>
          {status === undefined ? null : (
            <Text color={status.colour ?? spec.colour} dimColor={status.colour === undefined && !spec.hasContent}>{`  ${status.text}`}</Text>
          )}
        </Text>
      </Box>
      {spec.keys === undefined ? null : (
        <Box flexShrink={0} marginLeft={1}>
          {spec.keys}
        </Box>
      )}
    </Box>
  )
}

const FOOTER_MIN_ROWS = 7 // frame 2, header and rule 2, one row, rule and footer 2

/** Whether a block of this height has room for its footer; a block without a fixed height has. */
export const hasRoomForFooter = (height: number | undefined) => height === undefined || height >= FOOTER_MIN_ROWS

/** Draws one block: header, rule, area, footer; framed when docked. A block that is too short drops its footer. */
export function panel(el: El, spec: PanelSpec, frame: PanelFrame): RenderChildren {
  const { Box } = el
  if (frame.compact === true) {
    return (
      <Box key={spec.key} paddingX={2} height={1} flexShrink={0} flexDirection="column" overflow="hidden">
        {header(el, spec)}
      </Box>
    )
  }
  const footer = spec.footer === undefined || !hasRoomForFooter(frame.height) ? null : spec.footer
  if (!frame.framed) {
    return (
      <Box key={spec.key} flexDirection="column">
        {header(el, spec)}
        {spec.area}
        {footer}
      </Box>
    )
  }
  return (
    <Box
      key={spec.key}
      flexDirection="column"
      borderStyle={frame.focused ? 'bold' : 'round'}
      borderColor={spec.colour}
      borderDimColor={!spec.hasContent}
      paddingX={1}
      height={frame.height}
      flexGrow={frame.grows === true ? 1 : 0}
      flexShrink={0}
      overflow="hidden"
    >
      {header(el, spec)}
      {rule(el, 'rule', frame.width)}
      {footer === null ? spec.area : (
        // The area gives way, never the footer: its keys stay on screen in a short block.
        <Box key="area" flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
          {spec.area}
        </Box>
      )}
      {footer === null ? null : (
        <Box key="footer-rows" flexDirection="column" flexShrink={0}>
          {rule(el, 'rule-footer', frame.width)}
          {footer}
        </Box>
      )}
    </Box>
  )
}

// ---- Table -------------------------------------------------------------------

/** A column: fixed `width`, or none for the one flexible column. */
export type Column = { title: string; width?: number }

/**
 * A small table: a bold header row in `colour`, a rule, then the rows. Each cell
 * is its own box, clipped to its width, so a long value never wraps the row.
 */
export function table(el: El, key: string, columns: Column[], rows: RenderChildren[][], d: { colour: string; width: number }): RenderChildren {
  const { Box, Text } = el
  const cell = (c: Column, i: number, content: RenderChildren) => (
    <Box key={`c-${i}`} width={c.width} flexGrow={c.width === undefined ? 1 : 0} flexShrink={c.width === undefined ? 1 : 0} overflow="hidden">
      {content}
    </Box>
  )
  return (
    <Box key={key} flexDirection="column">
      <Box flexDirection="row">
        {columns.map((c, i) =>
          cell(
            c,
            i,
            <Text weight="bold" color={d.colour} wrap="truncate-end">
              {c.title}
            </Text>,
          ),
        )}
      </Box>
      {rule(el, `${key}-rule`, d.width)}
      {rows.map((row, r) => (
        <Box key={`${key}-r${r}`} flexDirection="row" hover={rowHover(`${key}-r${r}`)}>
          {columns.map((c, i) => cell(c, i, row[i] ?? null))}
        </Box>
      ))}
    </Box>
  )
}
