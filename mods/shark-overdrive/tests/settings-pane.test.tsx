import { describe, expect, test } from 'claude-code/testing'

import { FIELDS, fieldKey } from '../src/model/settings'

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
  expect((await ui.find({ type: 'Text', text: /Or type/ }))?.text).toBe('Or type: /shark-settings tips off')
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

describe('Slack work settings', () => {
  test('slackParallel and slackTriageSkills are WORK fields next to the Slack rows', () => {
    const keys = FIELDS.map(f => f.key)
    expect(FIELDS[keys.indexOf('slackParallel')]).toMatchObject({ group: 'work', kind: 'number', fallback: 2 })
    expect(FIELDS[keys.indexOf('slackTriageSkills')]).toMatchObject({ group: 'work', kind: 'text', fallback: '' })
    expect(keys.indexOf('slackParallel')).toBe(keys.indexOf('slackApprovers') + 1)
  })
})

// Task T-20261211-420f: the Slack fields took no text in the pane, and /shark-settings refused a typed value.
const SLACK_TEXT = ['slackOwner', 'slackChannels', 'slackAllow', 'slackApprovers', 'slackTriageSkills']

describe('Slack text fields', () => {
  test('each Slack text field is a text field', () => {
    for (const key of SLACK_TEXT) expect(FIELDS.find(f => f.key === key)?.kind).toBe('text')
  })

  test('the pane draws an Input for a text field, and Save writes the typed text', async ($, on) => {
    const set: unknown[] = []
    on('config.list', () => ({ value: [] }))
    on('config.set', (_, e) => { set.push([e.key, e.value]); return { value: e.value } })
    on('ui.close', () => ({ value: undefined }))
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.input({ key: 'text-slackOwner', text: 'U08BF3UBSGK' })
    await ui.press({ key: 'save' })
    expect(set).toEqual([['shark-overdrive.slackOwner', 'U08BF3UBSGK']])
    await ui.unmount()
  })

  test('/shark-settings saves a typed text value, spaces kept', async ($, on) => {
    const set: unknown[] = []
    on('config.list', () => ({ value: [] }))
    on('config.set', (_, e) => { set.push([e.key, e.value]); return { value: e.value } })
    const done = await $.command.run({ ...TYPED, args: 'slackChannels C0CRNUURLN9=/Users/me/my repo' })
    expect(done.text).toContain('Saved slackChannels')
    expect(set).toEqual([['shark-overdrive.slackChannels', 'C0CRNUURLN9=/Users/me/my repo']])
  })

  test('/shark-settings with a text field and no value shows the usage', async ($, on) => {
    const set: unknown[] = []
    on('config.set', (_, e) => { set.push(e.key); return { value: e.value } })
    const done = await $.command.run({ ...TYPED, args: 'slackOwner' })
    expect(done.text).toContain('Usage')
    expect(set).toEqual([])
  })
})

// Decision D-20261130-cd90: Claude Code reads a mod's options only from the user settings, so a save goes there.
const TYPED = {
  command: 'shark-settings',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 180 },
} as const

describe('saves go to the user settings', () => {
  test('the pane offers no local or project place', async ($, on) => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await ui.find({ type: 'Button', text: /^ (local|project) $/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /Saves to/ }))?.text).toContain('user settings')
    await ui.unmount()
  })

  test('a typed value is saved with the config menu, and no file is written', async ($, on) => {
    const set: unknown[] = []
    let writes = 0
    on('config.list', () => ({ value: [] }))
    on('config.set', (_, e) => { set.push([e.key, e.value]); return { value: e.value } })
    on('fs.write', () => { writes += 1; return { value: undefined } })
    const done = await $.command.run({ ...TYPED, args: 'tips off' })
    expect(done.text).toContain('user settings')
    expect(set).toEqual([['shark-overdrive.tips', false]])
    expect(writes).toBe(0)
  })

  test('local and project are refused with the reason', async ($, on) => {
    const set: unknown[] = []
    on('config.set', (_, e) => { set.push(e.key); return { value: e.value } })
    for (const place of ['local', 'project']) {
      const done = await $.command.run({ ...TYPED, args: `tips off ${place}` })
      expect(done.text).toContain('Not saved')
    }
    expect(set).toEqual([])
  })
})

// Live check 2026-12-05 (T-20261204-53d0): each rule of a block was 2 columns wider than the block, so it ended in "…".
test('each rule fits its place: the pane padding and the block frame take 6 columns', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rules = (await ui.findAll({ type: 'Text', text: /^─+$/ })).map(r => r.text?.length ?? 0)
  expect(rules.length).toBeGreaterThan(4)
  expect(Math.max(...rules)).toBe(PANE.props.bodyColumns - 2)
  expect(rules.filter(n => n !== PANE.props.bodyColumns - 2).every(n => n === PANE.props.bodyColumns - 6)).toBe(true)
  await ui.unmount()
})
