/** The music part of the SESSION block as data: what each row says, which keys act, and what `/shark-music` sends. */
import type { MusicStatus } from '../../types'
import { docPath } from './path'

/** What the player gave back: the status, or why there is none. The kit's `player.ts` makes it. */
export type PlayerAnswer =
  | { kind: 'status'; status: MusicStatus }
  | { kind: 'down' }
  | { kind: 'bad-command' }
  | { kind: 'failed' }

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
}

const CREDIT_ROW = 'Music by Purrple Cat · purrplecat.com'

/**
 * Gives the rows of the music part for the last answer of the player.
 *
 * @param answer - The last answer, or null before the first one.
 * @example
 * ```ts
 * musicView(null).head // 'music  —'
 * ```
 */
export function musicView(answer: PlayerAnswer | null): MusicView {
  const bare = { detail: null, isError: false, controls: null, credit: null, art: null }
  if (answer === null) return { ...bare, head: 'music  —' }
  if (answer.kind === 'down') return { ...bare, head: 'music  stopped', detail: STOPPED_TEXT, controls: { toggle: 'play' } }
  if (answer.kind !== 'status') return { ...bare, head: 'music  —', detail: UNREADABLE_TEXT, controls: { toggle: 'play' } }
  const s = answer.status
  return {
    head: `music  ${STATE_WORD[s.state]} · vol ${s.volume}${s.shuffle ? ' · shuffle' : ''}`,
    detail: s.error !== null ? s.error.text : s.track === null ? NO_TRACK : trackText(s.track),
    isError: s.error !== null,
    controls: { toggle: s.state === 'playing' ? 'pause' : 'play' },
    credit: s.credit === null ? null : CREDIT_ROW,
    art: s.art === null ? null : { png: s.art.png, rgba: s.art.rgba },
  }
}

/** The art as the pane draws it: the PNG as an `Image`, or the 8 x 8 pixels as half blocks. */
export type ArtDraw = { kind: 'image'; png: string } | { kind: 'blocks'; pixels: Uint8Array }

/**
 * Chooses how to draw the art: an `Image` where pictures may go out, else half blocks from the pixels, else no art.
 *
 * @param art - The `art` of the status.
 * @param pictures - True when the reader rule lets pictures out.
 * @param pixels - The 256 bytes of the `.rgba` file, or null when they are not known.
 */
export function artDraw(art: MusicView['art'], pictures: boolean, pixels: Uint8Array | null): ArtDraw | null {
  if (art === null) return null
  if (pictures) return { kind: 'image', png: art.png }
  return pixels === null ? null : { kind: 'blocks', pixels }
}

/** Gives `#rrggbb` of the pixel at column `x`, row `y` of 8 x 8 RGBA bytes; the alpha is ignored. */
export function pixelHex(pixels: Uint8Array, x: number, y: number): string {
  const at = (y * 8 + x) * 4
  return `#${[0, 1, 2].map(i => (pixels[at + i] ?? 0).toString(16).padStart(2, '0')).join('')}`
}

/** Gives the number of rows that the music part and the line above it take. */
export function musicRows(view: MusicView, art: ArtDraw | null): number {
  const text = [view.head, view.detail, view.controls, view.credit].filter(row => row !== null).length
  return 1 + Math.max(text, art === null ? 0 : ART_ROWS)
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
