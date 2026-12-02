import { describe, expect, test } from 'claude-code/testing'

import { diagramOf } from '../src/model/diagrams'
import { sgr } from '../src/ui/ansi'
import { mix } from '../src/ui/braille'
import { rgbOf } from '../src/ui/colour'
import { widthFor } from '../src/ui/panel'

describe('diagramOf', () => {
  test('a mermaid flowchart, a mermaid gantt chart and a shark-zones table each give their own kind', async () => {
    expect(diagramOf('mermaid', 'flowchart TD\nA --> B')?.kind).toBe('flow')
    expect(diagramOf('mermaid', 'gantt\n  dateFormat X\n  section S\n  read balance :a1, 0, 3')?.kind).toBe('timeline')
    expect(diagramOf('shark-zones', '| Property | UI |\n| --- | --- |\n| total | holds |')?.kind).toBe('zones')
  })

  test('another fence, a source that does not parse, or a source in the wrong fence gives null', async () => {
    expect(diagramOf('ts', 'flowchart TD\nA --> B')).toBe(null)
    expect(diagramOf('mermaid', 'sequenceDiagram\nA->>B: hi')).toBe(null)
    expect(diagramOf('mermaid', '| Property | UI |\n| --- | --- |\n| total | holds |')).toBe(null)
    expect(diagramOf('shark-zones', 'flowchart TD\nA --> B')).toBe(null)
  })
})

describe('widthFor', () => {
  test('takes the margin off the columns and keeps the result between 40 and the maximum', async () => {
    expect([widthFor(80, 110, 4), widthFor(300, 110, 4), widthFor(20, 110, 4)]).toEqual([76, 110, 40])
    expect([widthFor(80, 120, 6), widthFor(300, 120, 6), widthFor(20, 120, 6)]).toEqual([74, 120, 40])
  })

  test('an unknown viewport counts as 100 columns', async () => {
    expect([widthFor(undefined, 110, 4), widthFor(undefined, 120, 6)]).toEqual([96, 94])
  })
})

describe('rgbOf', () => {
  test('gives the three channels, and sgr and mix build on it', async () => {
    expect(rgbOf('#3fa7b5')).toEqual([63, 167, 181])
    expect(sgr('#3fa7b5')).toBe('\x1b[38;2;63;167;181m')
    expect([mix('#000000', '#ffffff', 0), mix('#000000', '#ffffff', 1), mix('#000000', '#fe0080', 0.5)]).toEqual(['#000000', '#ffffff', '#7f0040'])
  })
})
