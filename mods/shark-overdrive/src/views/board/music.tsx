/** The music part of the SESSION block: the art on the left, the rows of the player on the right. */
import { compactRowSegs, compactTimeSegs, compactTitleSegs, creditSegs, idleHeadSegs, idleVolumeSegs, luminance, meanColour, musicShape, progressSegs, quadrantCell, titleSegs, volumeSegs, type ArtDraw, type MusicKey, type MusicView, type MusicViewSetting, type Seg, type Tone } from '../../model/music'
import { MUSIC_VIEW_BUTTON } from '../../model/settings'
import { mix } from '../../ui/braille'
import { AMBER, BRIGHT, CORAL, DEEP, MUTED, STEEL, TRACK, VIOLET } from '../../ui/palette'
import { rule, type El } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'

export type MusicData = {
  view: MusicView
  art: ArtDraw | null
  width: number
  /** The setting `musicView`: the view while a track plays. */
  setting: MusicViewSetting
  onKey: (key: MusicKey) => () => void
}

const ART_COLUMNS = 8
const ART_ROWS = 4
const GAP = 1

const TONES: Record<Exclude<Tone, 'mood' | 'fill'>, string> = {
  bright: BRIGHT,
  steel: STEEL,
  amber: AMBER,
  coral: CORAL,
  muted: MUTED,
  track: TRACK,
  violet: VIOLET,
}
const MOOD_SHARE = 0.6
const MOOD_FLOOR = 0.25
const MOOD_STEPS = 20

/** Gives the accent of the playing track: the mean colour of the art mixed into violet, lifted toward bright until it is not dark. */
export function moodColour(pixels: Uint8Array | null): string {
  if (pixels === null) return VIOLET
  const mixed = mix(VIOLET, meanColour(pixels), MOOD_SHARE)
  for (let step = 0; step <= MOOD_STEPS; step += 1) {
    const lifted = mix(mixed, BRIGHT, step / MOOD_STEPS)
    if (luminance(lifted) >= MOOD_FLOOR) return lifted
  }
  return BRIGHT
}

/** Gives the colour of a run of text for the mood of the track. */
export function paint(seg: Seg, mood: string): string | undefined {
  if (seg.tone === undefined) return undefined
  if (seg.tone === 'mood') return mood
  return seg.tone === 'fill' ? mix(DEEP, mood, seg.at ?? 1) : TONES[seg.tone]
}

function quadrants(el: El, pixels: Uint8Array): RenderChildren {
  const { Box, Text } = el
  return (
    <Box key="music-art" flexDirection="column" width={ART_COLUMNS} flexShrink={0}>
      {Array.from({ length: ART_ROWS }, (_, r) => (
        <Text key={`art-${r}`} wrap="truncate-end">
          {Array.from({ length: ART_COLUMNS }, (_, c) => {
            const { glyph, fg, bg } = quadrantCell(pixels, c, r)
            return <Text key={`px-${r}-${c}`} color={fg} backgroundColor={bg}>{glyph}</Text>
          })}
        </Text>
      ))}
    </Box>
  )
}

function artColumn(el: El, art: ArtDraw | null): RenderChildren {
  if (art === null) return null
  const Image = (el as El & { Image?: any }).Image
  if (art.kind === 'blocks') return quadrants(el, art.pixels)
  if (Image === undefined) return null
  return <Image key="music-art" source={{ file: art.png, format: 'png' }} columns={ART_COLUMNS} rows={ART_ROWS} alt="album art" />
}

function line(el: El, key: string, segs: Seg[], mood: string): RenderChildren {
  const { Text } = el
  return (
    <Text key={key} wrap="truncate-end">
      {segs.map((seg, i) => (
        <Text key={`${key}-${i}`} color={paint(seg, mood)} bold={seg.bold}>{seg.text}</Text>
      ))}
    </Text>
  )
}

const noop = () => undefined
const TOGGLE_LABEL = { pause: '▮▮', play: '▶' } as const

function viewButton(el: El, d: MusicData): RenderChildren {
  const { Button } = el
  return <Button key={MUSIC_VIEW_BUTTON} hotkey="z" plain dimColor label={d.setting === 'full' ? '▴' : '▾'} onPress={noop} />
}

function keys(el: El, d: MusicData, extra: RenderChildren = null): RenderChildren {
  const { Box, Button } = el
  const toggle = d.view.controls?.toggle ?? 'play'
  return (
    <Box key="music-keys" flexDirection="row" gap={1}>
      <Button key="music-toggle" hotkey="m" plain dimColor label={TOGGLE_LABEL[toggle]} onPress={d.onKey('m')} />
      <Button key="music-next" hotkey="n" plain dimColor label="»" onPress={d.onKey('n')} />
      <Button key="music-vol-down" hotkey="[" plain dimColor label="−" onPress={d.onKey('[')} />
      <Button key="music-vol-up" hotkey="]" plain dimColor label="+" onPress={d.onKey(']')} />
      {extra}
    </Box>
  )
}

/** The rows of a player that gave a status: title, progress, volume with the keys, credit. */
function statusRows(el: El, d: MusicData, status: NonNullable<MusicView['status']>, mood: string): RenderChildren {
  const { Box } = el
  const vol = volumeSegs({ volume: status.volume, shuffle: status.shuffle, width: textWidth(d) })
  return [
    line(el, 'music-title', titleSegs(status), mood),
    line(el, 'music-progress', progressSegs({ status, width: textWidth(d) }), mood),
    <Box key="music-controls" flexDirection="row" gap={2}>
      {line(el, 'music-volume', vol, mood)}
      {keys(el, d, viewButton(el, d))}
    </Box>,
    d.view.credit === null ? null : line(el, 'music-credit', creditSegs(), mood),
  ]
}

/** The two rows of the compact view: icon, title, time and the view button; then the bar, the volume and the credit. */
function compactRows(el: El, d: MusicData, status: NonNullable<MusicView['status']>, mood: string): RenderChildren {
  const { Box, Text } = el
  return [
    <Box key="music-compact-head" flexDirection="row">
      <Box key="music-compact-title" flexGrow={1} flexShrink={1} overflow="hidden">
        {line(el, 'music-title', compactTitleSegs(status), mood)}
      </Box>
      <Box key="music-compact-time" flexShrink={0}>
        {line(el, 'music-time', compactTimeSegs(status), mood)}
      </Box>
      <Text key="music-compact-gap"> </Text>
      {viewButton(el, d)}
    </Box>,
    line(el, 'music-bar', compactRowSegs({ status, width: d.width }), mood),
  ]
}

/** The two rows of the idle view: the playlist, then the keys to start it and the volume, or the error text. */
function idleRows(el: El, d: MusicData, status: NonNullable<MusicView['status']>, mood: string): RenderChildren {
  const { Box, Button, Text } = el
  const second =
    status.error !== null ? (
      line(el, 'music-error', [{ text: status.error.text, tone: 'amber' }], mood)
    ) : (
      <Box key="music-hint" flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row">
          <Text key="music-hint-indent">{'  '}</Text>
          <Button key="music-toggle" hotkey="m" plain dimColor label="▶ play" onPress={d.onKey('m')} />
          <Text key="music-hint-dot" color={MUTED}>{' · '}</Text>
          <Button key="music-next" hotkey="n" plain dimColor label="» next" onPress={d.onKey('n')} />
        </Box>
        {line(el, 'music-volume', idleVolumeSegs(status.volume), mood)}
      </Box>
    )
  return [line(el, 'music-head', idleHeadSegs(status.source), mood), second]
}

/** The rows of a player that gave no status: the state words, and the key to start it. */
function plainRows(el: El, d: MusicData): RenderChildren {
  const { Text } = el
  const { view } = d
  return [
    <Text key="music-head" wrap="truncate-end" color={view.isLoading ? MUTED : undefined}>{view.head}</Text>,
    view.detail === null ? null : <Text key="music-detail" wrap="truncate-end">{view.detail}</Text>,
    view.controls === null ? null : keys(el, d),
  ]
}

const hasArt = (d: MusicData) => d.art !== null && musicShape(d.view, d.setting) === 'full'
const textWidth = (d: MusicData) => d.width - (hasArt(d) ? ART_COLUMNS + GAP : 0)

function statusView(el: El, d: MusicData, status: NonNullable<MusicView['status']>, mood: string): RenderChildren {
  const shape = musicShape(d.view, d.setting)
  if (shape === 'idle') return idleRows(el, d, status, mood)
  return shape === 'compact' ? compactRows(el, d, status, mood) : statusRows(el, d, status, mood)
}

function rows(el: El, d: MusicData): RenderChildren {
  const { Box } = el
  const { status } = d.view
  const mood = moodColour(d.art?.pixels ?? null)
  return (
    <Box key="music-rows" flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
      {status === null ? plainRows(el, d) : statusView(el, d, status, mood)}
    </Box>
  )
}

/** Draws the line under the SESSION rows and the music part below it. */
export function musicPart(el: El, d: MusicData): RenderChildren {
  const { Box } = el
  return (
    <Box key="music" flexDirection="column">
      {rule(el, 'music-rule', d.width)}
      <Box flexDirection="row" gap={GAP}>
        {hasArt(d) ? artColumn(el, d.art) : null}
        {rows(el, d)}
      </Box>
    </Box>
  )
}
