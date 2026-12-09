/** The music part of the SESSION block as data: what each row says, which keys act, and what `/shark-music` sends. */
import type { MusicStatus } from '../../types'
import { docPath } from './path'

/** What the player gave back: the status, or why there is none. The kit's `player.ts` makes it. */
export type PlayerAnswer =
  | { kind: 'status'; status: MusicStatus }
  | { kind: 'down' }
  | { kind: 'bad-command' }
  | { kind: 'failed' }

export const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const STOPPED_TEXT = 'Music stopped. Run /shark-music play.'
export const UNREADABLE_TEXT = 'Music status unreadable.'
export const USAGE_TEXT = 'Usage: /shark-music play, pause, next, volume N, playlist X, shuffle on or off, status.'
export const VOLUME_STEP = 10
const NO_TRACK = '—'
const ART_ROWS = 4

/** Gives `m:ss` for a count of seconds. */
export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

const STATE_WORD = { idle: 'stopped', playing: 'playing', paused: 'paused' } as const

type Track = NonNullable<MusicStatus['track']>
const trackText = (t: Track) => {
  const name = t.artist === null ? t.title : `${t.artist} - ${t.title}`
  if (t.isLive) return `${t.title}  live`
  return t.durationSec === null ? `${name}  ${clock(t.positionSec)}` : `${name}  ${clock(t.positionSec)} / ${clock(t.durationSec)}`
}

/** The rows of the music part, each one ready to draw. A `null` row is not drawn. */
export type MusicView = {
  head: string
  /** Row 2: the error text when the status has one, else the track. */
  detail: string | null
  isError: boolean
  controls: { toggle: 'pause' | 'play' } | null
  credit: string | null
  art: { png: string; rgba: string } | null
  /** True while the answer is not known: the head is the spinner, drawn in the muted colour. */
  isLoading: boolean
  /** The status behind the rows, or null when the player gave none. */
  status: MusicStatus | null
}

const CREDIT_ROW = 'Music by Purrple Cat · purrplecat.com'

/**
 * Gives the rows of the music part for the last answer of the player.
 *
 * @param answer - The last answer, or null before the first one.
 * @param frame - The spinner frame while the answer is null. Example: 3.
 * @example
 * ```ts
 * musicView(null, 0).head // 'music  ⠋'
 * ```
 */
export function musicView(answer: PlayerAnswer | null, frame = 0): MusicView {
  const bare = { detail: null, isError: false, controls: null, credit: null, art: null, status: null, isLoading: false }
  if (answer === null) return { ...bare, head: `music  ${SPINNER_FRAMES[frame % SPINNER_FRAMES.length]}`, isLoading: true }
  if (answer.kind === 'down') return { ...bare, head: 'music  stopped', detail: STOPPED_TEXT, controls: { toggle: 'play' } }
  if (answer.kind !== 'status') return { ...bare, head: 'music  —', detail: UNREADABLE_TEXT, controls: { toggle: 'play' } }
  return statusView(answer.status)
}

function statusView(s: MusicStatus): MusicView {
  return {
    head: `music  ${STATE_WORD[s.state]} · vol ${s.volume}${s.shuffle ? ' · shuffle' : ''}`,
    detail: s.error !== null ? s.error.text : s.track === null ? NO_TRACK : trackText(s.track),
    isError: s.error !== null,
    controls: { toggle: s.state === 'playing' ? 'pause' : 'play' },
    credit: s.credit === null ? null : CREDIT_ROW,
    art: s.art === null ? null : { png: s.art.png, rgba: s.art.rgba },
    isLoading: false,
    status: s,
  }
}

/** The art as the pane draws it: the PNG as an `Image`, or the 16 x 8 pixels as quadrants. Both carry the pixels that give the mood. */
export type ArtDraw = { kind: 'image'; png: string; pixels: Uint8Array | null } | { kind: 'blocks'; pixels: Uint8Array }

/**
 * Chooses how to draw the art: an `Image` where pictures may go out, else quadrants from the pixels, else no art.
 *
 * @param art - The `art` of the status.
 * @param pictures - True when the reader rule lets pictures out.
 * @param pixels - The 512 bytes of the `.rgba` file, or null when they are not known.
 */
export function artDraw(art: MusicView['art'], pictures: boolean, pixels: Uint8Array | null): ArtDraw | null {
  if (art === null) return null
  if (pictures) return { kind: 'image', png: art.png, pixels }
  return pixels === null ? null : { kind: 'blocks', pixels }
}

const ART_WIDTH = 16
type Rgb = [number, number, number]

const pixelAt = (pixels: Uint8Array, x: number, y: number): Rgb => {
  const at = (y * ART_WIDTH + x) * 4
  return [pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0]
}
const distance = (a: Rgb, b: Rgb) => a.reduce((sum, c, i) => sum + (c - b[i]!) ** 2, 0)
const hexOf = (rgb: number[]) => `#${rgb.map(c => c.toString(16).padStart(2, '0')).join('')}`
const meanOf = (list: Rgb[]) => hexOf([0, 1, 2].map(i => Math.round(list.reduce((sum, c) => sum + c[i]!, 0) / list.length)))

/** Gives the indexes of the 2 pixels with the largest distance, the first pair on a tie. */
function seedsOf(cell: Rgb[]): [number, number, number] {
  let best: [number, number, number] = [0, 1, -1]
  for (let a = 0; a < cell.length; a += 1) {
    for (let b = a + 1; b < cell.length; b += 1) {
      const far = distance(cell[a]!, cell[b]!)
      if (far > best[2]) best = [a, b, far]
    }
  }
  return best
}

const QUADRANTS = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'

/**
 * Gives the quadrant glyph and the two colours of one cell of 2 x 2 pixels.
 *
 * @param pixels - The 512 RGBA bytes of a 16 x 8 cover.
 * @param col - The cell column, 0 to 7.
 * @param row - The cell row, 0 to 3.
 * @returns The glyph that fills the group of the top-left pixel, that group's mean colour, and the mean of the rest.
 */
export function quadrantCell(pixels: Uint8Array, col: number, row: number): { glyph: string; fg: string; bg: string } {
  const cell = [0, 1, 2, 3].map(i => pixelAt(pixels, 2 * col + (i % 2), 2 * row + Math.floor(i / 2)))
  const [a, b, far] = seedsOf(cell)
  if (far === 0) return { glyph: '█', fg: meanOf(cell), bg: meanOf(cell) }
  const first = cell.map((c, i) => i === a || (i !== b && distance(c, cell[a]!) <= distance(c, cell[b]!)))
  const topLeft = first[0]!
  const group = (on: boolean) => cell.filter((_, i) => first[i] === on)
  const mask = first.reduce((m, f, i) => (f === topLeft ? m | (1 << i) : m), 0)
  const other = group(!topLeft)
  const fg = meanOf(group(topLeft))
  return { glyph: QUADRANTS[mask]!, fg, bg: other.length === 0 ? fg : meanOf(other) }
}

/**
 * Gives the mean colour of all pixels of a 16 x 8 cover.
 *
 * @param pixels - The 512 RGBA bytes.
 */
export function meanColour(pixels: Uint8Array): string {
  return meanOf(Array.from({ length: pixels.length / 4 }, (_, i) => pixelAt(pixels, i % ART_WIDTH, Math.floor(i / ART_WIDTH))))
}

const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)

/** Gives the WCAG relative luminance of a `#rrggbb` colour, from 0 to 1. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => linear(parseInt(hex.slice(i, i + 2), 16)))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** The colour roles of the music part. The view maps each one to a colour of the palette. */
export type Tone = 'bright' | 'steel' | 'amber' | 'coral' | 'muted' | 'track' | 'violet' | 'mood' | 'fill'
/** A run of text with one role. `at` is the place in the gradient of a `fill` cell, 0 to 1. */
export type Seg = { text: string; tone?: Tone; at?: number; bold?: boolean }

const MIN_BAR = 4
const ICONS: Record<MusicStatus['state'], Seg> = {
  playing: { text: '▶', tone: 'mood' },
  paused: { text: '▮▮', tone: 'amber' },
  idle: { text: '■', tone: 'muted' },
}
const widthOf = (segs: Seg[]) => segs.reduce((n, s) => n + s.text.length, 0)

/**
 * Gives the cells of the progress bar: the filled cells, the head and the rest.
 *
 * @param p - The position and the duration in seconds, the cells that the bar has, and whether the player plays.
 */
export function barSegs(p: { positionSec: number; durationSec: number; width: number; playing: boolean }): Seg[] {
  const share = p.durationSec > 0 ? p.positionSec / p.durationSec : 0
  const filled = Math.min(p.width, Math.max(0, Math.round(share * p.width)))
  const hasHead = filled > 0 && filled < p.width
  const cells: Seg[] = Array.from({ length: filled }, (_, i) =>
    p.playing ? { text: '━', tone: 'fill', at: (i + 1) / filled } : { text: '━', tone: 'muted' },
  )
  const head: Seg[] = hasHead ? [{ text: '╸', tone: p.playing ? 'bright' : 'muted' }] : []
  const rest = p.width - filled - head.length
  return [...cells, ...head, ...(rest > 0 ? [{ text: '─'.repeat(rest), tone: 'track' as const }] : [])]
}

function timeSegs(track: Track): Seg[] {
  if (track.isLive) return [{ text: ' ● LIVE', tone: 'coral' }]
  if (track.durationSec === null) return [{ text: ` ${clock(track.positionSec).padStart(5)}`, tone: 'steel' }]
  const total = clock(track.durationSec)
  return [
    { text: ` ${clock(track.positionSec).padStart(total.length)}`, tone: 'steel' },
    { text: ` / ${total}`, tone: 'muted' },
  ]
}

function fillBar(s: MusicStatus, width: number): Seg[] {
  const track = s.track
  if (track === null || track.isLive || track.durationSec === null) return [{ text: '─'.repeat(width), tone: 'track' }]
  return barSegs({ positionSec: track.positionSec, durationSec: track.durationSec, width, playing: s.state === 'playing' })
}

/**
 * Gives row 2 of the music part: the icon, the bar and the time, or the error text.
 *
 * @param p - The status and the text width in columns. Under 4 bar cells, the row has only the icon and the time.
 */
export function progressSegs(p: { status: MusicStatus; width: number }): Seg[] {
  const { status: s, width } = p
  if (s.error !== null) return [{ text: s.error.text, tone: 'amber' }]
  const icon = [ICONS[s.state], { text: ' ' }]
  const track = s.track
  const time = track === null ? [] : timeSegs(track)
  const barWidth = width - 2 - widthOf(time) - 1
  if (barWidth < MIN_BAR) return [...icon, ...time]
  const bar = fillBar(s, barWidth)
  return [...icon, ...bar, ...time]
}

/** The text width from which row 3 has room for the ten volume cells next to the keys. */
const VOLUME_CELLS_FROM = 48

/**
 * Gives row 3 of the music part without the keys: the label, the ten volume cells, the number and the shuffle mark.
 * Below a text width of 48 columns, the row has the number only, so that the keys fit.
 *
 * @param p - The volume from 0 to 100, whether shuffle is on, and the text width in columns.
 * @example
 * volumeSegs({ volume: 15, shuffle: false, width: 39 }) // vol 15
 */
export function volumeSegs(p: { volume: number; shuffle: boolean; width: number }): Seg[] {
  const shuffle: Seg[] = p.shuffle ? [{ text: ' ⇄', tone: 'mood' }] : []
  if (p.width < VOLUME_CELLS_FROM) return [{ text: 'vol ', tone: 'muted' }, { text: String(p.volume), tone: 'steel' }, ...shuffle]
  const on = Math.min(10, Math.max(0, Math.round(p.volume / 10)))
  return [
    { text: 'vol ', tone: 'muted' },
    ...Array.from({ length: 10 }, (_, i): Seg => (i < on ? { text: '▰', tone: 'mood' } : { text: '▱', tone: 'track' })),
    { text: String(p.volume).padStart(3), tone: 'steel' },
    ...shuffle,
  ]
}

/** Gives row 1 of the music part: the title, and the artist when the credit row does not name it. */
export function titleSegs(s: MusicStatus): Seg[] {
  const track = s.track
  if (track === null) return [{ text: NO_TRACK, tone: 'muted' }]
  const isCredited = s.credit !== null && track.artist === 'Purrple Cat'
  const hasArtist = track.artist !== null && track.artist !== '' && !isCredited
  return [{ text: track.title, tone: 'bright', bold: true }, ...(hasArtist ? [{ text: ` · ${track.artist}`, tone: 'steel' as const }] : [])]
}

/** Gives row 4 of the music part: the credit line. */
export const creditSegs = (): Seg[] => [
  { text: 'Music by ', tone: 'muted' },
  { text: 'Purrple Cat', tone: 'violet' },
  { text: ' · purrplecat.com', tone: 'muted' },
]

/** The setting `musicView`: how the music part looks while a track plays. */
export type MusicViewSetting = 'full' | 'compact'
/** What the music part draws now: the rows of a player without status, the idle view, or the view of the setting. */
export type MusicShape = 'plain' | MusicViewSetting | 'idle'

/** Gives the shape of the music part for the last answer and the setting. */
export function musicShape(view: MusicView, setting: MusicViewSetting): MusicShape {
  if (view.status === null) return 'plain'
  return view.status.state === 'idle' ? 'idle' : setting
}

/** Gives the name of the source of the idle view: a lofijazz id as words, or the title of a playlist. */
function sourceName(source: MusicStatus['source']): string {
  if (source.kind !== 'lofijazz') return source.title
  const words = source.id.replace(/^lofijazz:/, '').replaceAll('-', ' ')
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

/** Gives row 1 of the idle view: the note, the source name and the track count. */
export function idleHeadSegs(source: MusicStatus['source']): Seg[] {
  const tracks = `${source.tracks} ${source.tracks === 1 ? 'track' : 'tracks'}`
  const kind = source.kind === 'lofijazz' ? ' · lofijazz' : ''
  return [
    { text: '♪', tone: 'mood' },
    { text: ' ' },
    { text: sourceName(source), tone: 'bright' },
    { text: `${kind} · ${tracks}`, tone: 'muted' },
  ]
}

/** Gives the volume at the right of row 2 of the idle view. */
export const idleVolumeSegs = (volume: number): Seg[] => [
  { text: 'vol ', tone: 'muted' },
  { text: String(volume), tone: 'steel' },
]

const CREDIT_TAIL: Seg[] = [
  { text: ' · ', tone: 'muted' },
  { text: 'Music by ', tone: 'muted' },
  { text: 'Purrple Cat', tone: 'violet' },
]
const compactVolumeSegs = (volume: number): Seg[] => [{ text: ' vol ', tone: 'muted' }, { text: String(volume), tone: 'steel' }]

/** Gives the time at the right of row 1 of the compact view: empty when no track is known. */
export const compactTimeSegs = (s: MusicStatus): Seg[] => (s.track === null ? [] : timeSegs(s.track))

/** Gives the icon and the title at the left of row 1 of the compact view. */
export const compactTitleSegs = (s: MusicStatus): Seg[] => [ICONS[s.state], { text: ' ' }, ...titleSegs(s)]

/**
 * Gives row 2 of the compact view: the bar and the volume, or the error text, then the credit.
 * The bar shrinks to 4 cells first, then the volume goes. The credit stays.
 *
 * @param p - The status and the text width in columns.
 */
export function compactRowSegs(p: { status: MusicStatus; width: number }): Seg[] {
  const { status: s, width } = p
  const credit = s.credit === null ? [] : CREDIT_TAIL
  if (s.error !== null) return [{ text: s.error.text, tone: 'amber' }, ...credit]
  const volume = compactVolumeSegs(s.volume)
  const room = width - widthOf(credit)
  const hasVolume = room - widthOf(volume) >= MIN_BAR
  const barWidth = Math.max(MIN_BAR, room - (hasVolume ? widthOf(volume) : 0))
  return [...fillBar(s, barWidth), ...(hasVolume ? volume : []), ...credit]
}

const IDLE_ROWS = 2
const COMPACT_ROWS = 2

/**
 * Gives the number of rows that the music part takes, without the line above it.
 *
 * @param setting - The setting `musicView`.
 */
export function musicRows(view: MusicView, art: ArtDraw | null, setting: MusicViewSetting): number {
  const shape = musicShape(view, setting)
  if (shape === 'idle') return IDLE_ROWS
  if (shape === 'compact') return COMPACT_ROWS
  const text = [view.head, view.detail, view.controls, view.credit].filter(row => row !== null).length
  return Math.max(text, art === null ? 0 : ART_ROWS)
}

/** Gives the one-line answer of `/shark-music` for an answer of the player. */
export function summaryOf(answer: PlayerAnswer): string {
  if (answer.kind === 'down') return STOPPED_TEXT
  if (answer.kind === 'bad-command') return USAGE_TEXT
  if (answer.kind === 'failed') return UNREADABLE_TEXT
  const { head, detail } = musicView(answer)
  return detail === null || detail === NO_TRACK ? head : `${head} · ${detail}`
}

export type MusicKey = 'm' | 'n' | '[' | ']'
export type KeyAction = { kind: 'send'; words: string[] } | { kind: 'start' } | { kind: 'none' }

/**
 * Gives what a music key does for the last answer. `m` starts the player when no status is known.
 *
 * @example
 * ```ts
 * keyAction(down, 'm') // { kind: 'start' }
 * ```
 */
export function keyAction(answer: PlayerAnswer | null, key: MusicKey): KeyAction {
  if (key === 'm') {
    if (answer?.kind !== 'status') return { kind: 'start' }
    return { kind: 'send', words: [answer.status.state === 'playing' ? 'pause' : 'play'] }
  }
  if (answer?.kind !== 'status') return { kind: 'none' }
  if (key === 'n') return { kind: 'send', words: ['next'] }
  const step = key === '[' ? -VOLUME_STEP : VOLUME_STEP
  return { kind: 'send', words: ['volume', String(Math.min(100, Math.max(0, answer.status.volume + step)))] }
}

export type CommandPlan = { kind: 'status' } | { kind: 'start' } | { kind: 'send'; words: string[] } | { kind: 'usage' }

const SEND_VERBS = ['pause', 'next', 'volume', 'playlist', 'shuffle']
const isRemote = (value: string) => /^(https?:\/\/|lofijazz:)/i.test(value)

/** Gives a playlist argument for the player: a URL, `default` and `lofijazz:` words stay, a relative path becomes absolute. */
const playlistArg = (value: string, root: string) =>
  value === '' || value === 'default' || isRemote(value) || /^([a-z]:[\\/]|\/)/i.test(value) ? value : docPath(value, root)

/**
 * Gives what `/shark-music` does for its arguments.
 *
 * @param args - The text after the command. Example: `volume 50`.
 * @param root - The session root, which a relative playlist path starts from.
 * @example
 * ```ts
 * commandPlan('playlist lists/a.m3u', '/w') // { kind: 'send', words: ['playlist', '/w/lists/a.m3u'] }
 * ```
 */
export function commandPlan(args: string, root: string): CommandPlan {
  const [, verb = '', rest = ''] = /^(\S*)\s*(.*)$/s.exec(args.trim()) ?? []
  const word = verb.toLowerCase()
  if (word === '' || word === 'status') return { kind: 'status' }
  if (word === 'play') return { kind: 'start' }
  if (!SEND_VERBS.includes(word)) return { kind: 'usage' }
  const words = word === 'playlist' ? [playlistArg(rest.trim(), root)] : rest.split(/\s+/).filter(w => w !== '')
  return { kind: 'send', words: [word, ...words.filter(w => w !== '')] }
}
