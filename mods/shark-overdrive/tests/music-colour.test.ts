import { describe, expect, test } from 'claude-code/testing'
import { barSegs, luminance, progressSegs, quadrantCell, volumeSegs } from '../src/model/music'
import { moodColour, paint } from '../src/views/board/music'
import { AMBER, BRIGHT, DEEP, MUTED, VIOLET } from '../src/ui/palette'
import { mix } from '../src/ui/braille'
import { status } from './music-harness'

const WIDTH = 16

/** 16 x 8 opaque RGBA bytes, every pixel `base`, with the pixels of `paint` (`[x, y, '#rrggbb']`) set. */
function art(base: string, paint: Array<[number, number, string]> = []): Uint8Array {
  const bytes = new Uint8Array(WIDTH * 8 * 4)
  const set = (at: number, hex: string) => bytes.set([1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).concat(255), at * 4)
  for (let i = 0; i < WIDTH * 8; i += 1) set(i, base)
  for (const [x, y, hex] of paint) set(y * WIDTH + x, hex)
  return bytes
}

const text = (segs: Array<{ text: string }>) => segs.map(s => s.text).join('')

describe('the art in quadrants', () => {
  test('quadrant splits two colours', () => {
    const pixels = art('#000000', [[0, 0, '#ff0000'], [1, 0, '#ff0000'], [0, 1, '#0000ff'], [1, 1, '#0000ff']])
    expect(quadrantCell(pixels, 0, 0)).toEqual({ glyph: '▀', fg: '#ff0000', bg: '#0000ff' })
  })

  test('flat cell is a full block', () => {
    expect(quadrantCell(art('#336699'), 3, 2)).toEqual({ glyph: '█', fg: '#336699', bg: '#336699' })
  })

  test('the glyph follows the group of the top-left pixel', () => {
    const pixels = art('#000000', [[1, 1, '#ffffff']])
    expect(quadrantCell(pixels, 0, 0)).toEqual({ glyph: '▛', fg: '#000000', bg: '#ffffff' })
  })

  test('a tie joins the first seed', () => {
    const pixels = art('#000000', [[0, 0, '#ff0000'], [0, 1, '#0000ff']])
    expect(quadrantCell(pixels, 0, 0).glyph).toBe('▜')
  })
})

describe('the mood colour', () => {
  test('dark art lifts the mood', () => {
    const mood = moodColour(art('#101010'))
    expect(luminance(mood)).toBeGreaterThanOrEqual(0.25)
    const base = mix(VIOLET, '#101010', 0.6)
    const step = [...Array(21).keys()].find(i => mix(base, BRIGHT, i / 20) === mood)!
    expect(step).toBeGreaterThan(0)
    expect(luminance(mix(base, BRIGHT, (step - 1) / 20))).toBeLessThan(0.25)
  })

  test('no art mood is violet', () => {
    expect(moodColour(null)).toBe(VIOLET)
  })
})

describe('the bar and the volume', () => {
  const MOOD = '#44aa88'
  const bar = (playing: boolean) => barSegs({ positionSec: 30, durationSec: 120, width: 20, playing })

  test('bar fills with a gradient', () => {
    const cells = bar(true)
    expect(text(cells)).toBe(`${'━'.repeat(5)}╸${'─'.repeat(14)}`)
    expect(paint(cells[0]!, MOOD)).toBe(mix(DEEP, MOOD, 0.2))
    expect(paint(cells[4]!, MOOD)).toBe(MOOD)
    expect(cells[5]).toEqual({ text: '╸', tone: 'bright' })
    expect(cells[6]!.tone).toBe('track')
  })

  test('paused bar is muted', () => {
    const cells = bar(false)
    expect(cells.slice(0, 6).map(c => paint(c, MOOD))).toEqual(Array(6).fill(MUTED))
    const row = progressSegs({ status: status({ state: 'paused' }), width: 39 })
    expect(paint(row[0]!, MOOD)).toBe(AMBER)
    expect(row[0]!.text).toBe('▮▮')
  })

  test('a full bar has no head', () => {
    expect(text(barSegs({ positionSec: 120, durationSec: 120, width: 6, playing: true }))).toBe('━━━━━━')
  })

  test('an empty bar has no head', () => {
    expect(text(barSegs({ positionSec: 0, durationSec: 120, width: 6, playing: true }))).toBe('──────')
  })

  test('volume cells follow the volume', () => {
    expect(volumeSegs({ volume: 60, shuffle: true, width: 60 })).toEqual([
      { text: 'vol ', tone: 'muted' },
      ...Array(6).fill({ text: '▰', tone: 'mood' }),
      ...Array(4).fill({ text: '▱', tone: 'track' }),
      { text: ' 60', tone: 'steel' },
      { text: ' ⇄', tone: 'mood' },
    ])
  })

  test('a narrow row shows the volume number and no cells, so the keys fit', () => {
    expect(volumeSegs({ volume: 15, shuffle: true, width: 39 })).toEqual([
      { text: 'vol ', tone: 'muted' },
      { text: '15', tone: 'steel' },
      { text: ' ⇄', tone: 'mood' },
    ])
  })

  test('the cells come back at a text width of 48', () => {
    expect(text(volumeSegs({ volume: 15, shuffle: false, width: 48 })).startsWith('vol ▰▰▱')).toBe(true)
    expect(text(volumeSegs({ volume: 15, shuffle: false, width: 47 }))).toBe('vol 15')
  })

  test('the volume number is 3 columns wide', () => {
    expect(text(volumeSegs({ volume: 100, shuffle: false, width: 60 })).endsWith('100')).toBe(true)
  })
})

describe('row 2', () => {
  const row = (over = {}, width = 39) => progressSegs({ status: status(over), width })

  test('the time ends the row and has a fixed width', () => {
    expect(text(row()).endsWith(' 1:05 / 1:53')).toBe(true)
    expect(text(row()).length).toBeLessThanOrEqual(39)
    expect(text(row({ track: { ...status().track!, positionSec: 5 } })).endsWith(' 0:05 / 1:53')).toBe(true)
  })

  test('narrow row keeps icon and time', () => {
    expect(text(row({}, 18))).toBe('▶  1:05 / 1:53')
  })

  test('the live badge replaces the time', () => {
    const live = row({ track: { ...status().track!, isLive: true, durationSec: null } })
    expect(live.at(-1)).toEqual({ text: ' ● LIVE', tone: 'coral' })
    expect(live.filter(s => s.text.startsWith('─')).every(s => s.tone === 'track')).toBe(true)
    expect(text(live)).not.toMatch(/━/)
  })

  test('the error text replaces the row', () => {
    expect(row({ error: { code: 'track-failed', text: 'T' } })).toEqual([{ text: 'T', tone: 'amber' }])
  })
})
