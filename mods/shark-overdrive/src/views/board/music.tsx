/** The music part of the SESSION block: the art on the left, the rows of the player on the right. */
import { pixelHex, type ArtDraw, type MusicKey, type MusicView } from '../../model/music'
import { AMBER, MUTED } from '../../ui/palette'
import { rule, type El } from '../../ui/panel'
import type { RenderChildren } from 'claude-code'

export type MusicData = {
  view: MusicView
  art: ArtDraw | null
  width: number
  onKey: (key: MusicKey) => () => void
}

const ART_COLUMNS = 8
const ART_ROWS = 4
const GAP = 1

function halfBlocks(el: El, pixels: Uint8Array): RenderChildren {
  const { Box, Text } = el
  return (
    <Box key="music-art" flexDirection="column" width={ART_COLUMNS} flexShrink={0}>
      {Array.from({ length: ART_ROWS }, (_, r) => (
        <Text key={`art-${r}`} wrap="truncate-end">
          {Array.from({ length: ART_COLUMNS }, (_, c) => (
            <Text key={`px-${r}-${c}`} color={pixelHex(pixels, c, 2 * r)} backgroundColor={pixelHex(pixels, c, 2 * r + 1)}>▀</Text>
          ))}
        </Text>
      ))}
    </Box>
  )
}

function artColumn(el: El, art: ArtDraw | null): RenderChildren {
  if (art === null) return null
  const Image = (el as El & { Image?: any }).Image
  if (art.kind === 'blocks') return halfBlocks(el, art.pixels)
  if (Image === undefined) return null
  return <Image key="music-art" source={{ file: art.png, format: 'png' }} columns={ART_COLUMNS} rows={ART_ROWS} alt="album art" />
}

function rows(el: El, d: MusicData): RenderChildren {
  const { Box, Text, Button } = el
  const { view } = d
  return (
    <Box key="music-rows" flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
      <Text key="music-head" wrap="truncate-end">{view.head}</Text>
      {view.detail === null ? null : (
        <Text key="music-detail" color={view.isError ? AMBER : undefined} wrap="truncate-end">{view.detail}</Text>
      )}
      {view.controls === null ? null : (
        <Box key="music-keys" flexDirection="row" gap={1}>
          <Button key="music-toggle" hotkey="m" plain label={view.controls.toggle} onPress={d.onKey('m')} />
          <Button key="music-next" hotkey="n" plain label="next" onPress={d.onKey('n')} />
          <Button key="music-vol-down" hotkey="[" plain label="vol-" onPress={d.onKey('[')} />
          <Button key="music-vol-up" hotkey="]" plain label="vol+" onPress={d.onKey(']')} />
        </Box>
      )}
      {view.credit === null ? null : <Text key="music-credit" color={MUTED} wrap="truncate-end">{view.credit}</Text>}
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
        {artColumn(el, d.art)}
        {rows(el, d)}
      </Box>
    </Box>
  )
}
