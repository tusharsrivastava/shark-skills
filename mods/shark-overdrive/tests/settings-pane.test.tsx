import { describe, expect, test } from 'claude-code/testing'

import { FIELDS, fieldKey } from '../hooks/settings-pane'

const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-overdrive-settings',
  props: { title: 'shark settings', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('the settings pane draws its fields', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const row = await ui.find({ type: 'Text', text: /SETTINGS/ })
  expect(row?.text).toBe('SETTINGS')
  for (const title of ['LOOK', 'SIDE PANEL', 'WORK', 'SAVE']) expect((await ui.find({ type: 'Text', text: new RegExp(title) }))?.text).toContain(title)
  expect((await ui.find({ type: 'Text', text: /Or type/ }))?.text).toBe('Or type: /shark-settings tips off local')
  await ui.unmount()
})

test('every field gets a one-character hotkey that the other keys do not use', async () => {
  const keys = FIELDS.map((_, i) => fieldKey(i))
  for (const k of keys) expect(k).toMatch(/^[0-9a-z]$/)
  expect(new Set([...keys, 'l', 'p', 'u', 's']).size).toBe(keys.length + 4)
})

describe('show files in the reader', () => {
  test('a WORK setting, on by default, next to the reader', async () => {
    const i = FIELDS.findIndex(f => f.key === 'readerShowFiles')
    expect(FIELDS[i]).toMatchObject({ group: 'work', kind: 'toggle', fallback: true })
    expect(FIELDS[i - 1]?.key).toBe('reader')
  })
})
