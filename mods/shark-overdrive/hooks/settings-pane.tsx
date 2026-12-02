import type { CommandRunInput, EngineInterface, Hook, On, PluginOptions } from 'claude-code'

import { iconSet } from '../src/ui/icons'
import { groupPanel, savePanel, settingsHeader, type GroupName, type SettingRow, type Source } from '../src/views/settings'

// The settings pane: `/shark-overdrive:settings`. It shows each userConfig
// field with its value now and where that value comes from, lets the user pick
// new values, and saves them to the user settings with $.config.set, as the
// /config menu does. Claude Code does not read a mod's options from the project
// or local settings, so a save there does nothing (D-20261130-cd90).
// A save changes the plugin's options, and the engine reloads the mod with them.

type Engine = EngineInterface
type Value = string | boolean | number

type Field = {
  key: string
  label: string
  group: GroupName
  kind: 'pick' | 'toggle' | 'number'
  choices: readonly string[]
  fallback: Value
}

// In the order the pane shows them: by group, each group's keys in a run.
export const FIELDS: readonly Field[] = [
  { key: 'statusLine', label: 'Status line', group: 'look', kind: 'pick', choices: ['shark', 'shark+command', 'command'], fallback: 'shark' },
  { key: 'spinnerVerbs', label: 'Spinner words', group: 'look', kind: 'toggle', choices: ['on', 'off'], fallback: true },
  { key: 'tips', label: 'Shark tips', group: 'look', kind: 'toggle', choices: ['on', 'off'], fallback: true },
  { key: 'theme', label: 'Desktop theme', group: 'look', kind: 'pick', choices: ['deep-water', 'off'], fallback: 'deep-water' },
  { key: 'icons', label: 'Icons', group: 'look', kind: 'pick', choices: ['nerd', 'plain'], fallback: 'nerd' },
  { key: 'panesOnStartup', label: 'Open at start', group: 'panel', kind: 'toggle', choices: ['on', 'off'], fallback: false },
  { key: 'layout', label: 'Layout', group: 'panel', kind: 'pick', choices: ['auto', 'compact', 'wide', 'mini'], fallback: 'auto' },
  { key: 'dockSections', label: 'Blocks', group: 'panel', kind: 'pick', choices: ['session,health,waiting', 'session,waiting,health', 'health,waiting,session', 'waiting,health,session', 'waiting,session', 'waiting,health,lanes,session'], fallback: 'session,health,waiting' },
  { key: 'reader', label: 'Document reader', group: 'work', kind: 'pick', choices: ['auto', 'typeset', 'text'], fallback: 'auto' },
  { key: 'readerShowFiles', label: 'Show files in it', group: 'work', kind: 'toggle', choices: ['on', 'off'], fallback: true },
  { key: 'renderDiagrams', label: 'Draw diagrams', group: 'work', kind: 'toggle', choices: ['on', 'off'], fallback: true },
]

const PANE = 'shark-overdrive-settings'
const COMMAND = 'shark-overdrive:settings'
const SHORT_COMMAND = 'shark-settings'
const PLUGIN = 'shark-overdrive'

const asChoice = (field: Field, value: Value) => (field.kind === 'toggle' ? (value ? 'on' : 'off') : String(value))
const fromChoice = (field: Field, choice: string): Value =>
  field.kind === 'toggle' ? choice === 'on' : field.kind === 'number' ? Number(choice) : choice

// Pane state. Module state is enough: a save reloads the mod, and the pane then
// shows the saved values again.
let draft: Record<string, string> = {}
let sources: Record<string, Source> = {}
let message = ''

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

// The options that one settings source holds for this plugin, under any key
// that names it (`shark-overdrive`, `shark-overdrive@inline`, ...).
const optionsIn = (settings: unknown): Json => {
  if (!isObject(settings) || !isObject(settings.pluginConfigs)) return {}
  const configs = settings.pluginConfigs
  const merged: Json = {}
  for (const [name, entry] of Object.entries(configs)) {
    if ((name === PLUGIN || name.startsWith(`${PLUGIN}@`)) && isObject(entry) && isObject(entry.options)) {
      Object.assign(merged, entry.options)
    }
  }
  return merged
}

// Where each field's value comes from: the user settings or the default.
const readSources = async ($: Engine) => {
  const found: Record<string, Source> = {}
  for (const field of FIELDS) found[field.key] = 'default'
  try {
    const held = optionsIn(await $.settings.read({ source: 'user' }))
    for (const field of FIELDS) if (field.key in held) found[field.key] = 'user'
  } catch {
    // Settings that cannot be read set nothing.
  }
  return found
}

// The key this plugin's settings use in the files: the one /config uses.
const pluginKey = async ($: Engine) => {
  try {
    const row = (await $.config.list()).find(r => FIELDS.some(f => r.key.endsWith(`.${f.key}`)) && r.key.startsWith(PLUGIN))
    if (row !== undefined) return row.key.slice(0, row.key.lastIndexOf('.'))
  } catch {
    // Fall back to the plain name.
  }
  return PLUGIN
}

const changedValues = (options: PluginOptions) => {
  const out: Record<string, Value> = {}
  for (const field of FIELDS) {
    const now = asChoice(field, (options[field.key] as Value | undefined) ?? field.fallback)
    const picked = draft[field.key] ?? now
    if (picked !== now) out[field.key] = fromChoice(field, picked)
  }
  return out
}

const saveToUser = async ($: Engine, key: string, values: Record<string, Value>) => {
  for (const [field, value] of Object.entries(values)) {
    const result = await $.config.set({ key: `${key}.${field}`, value })
    if ('deny' in result && result.deny !== undefined) return `Not saved: ${field}: ${String(result.deny)}`
  }
  return ''
}

// Like Claude Code's own panels: the pane opens with the keys, Esc closes it,
// and typing in the prompt closes it (the prompt.edit hook below).
let paneOpen = false
const OPEN_ARGS = { id: PANE, title: 'shark settings', focus: true, closeOnEscape: true, columns: 84, backgroundColor: 'transparent' } as const

const open = async ($: Engine) => {
  draft = {}
  message = ''
  sources = await readSources($)
  await $.ui.open(OPEN_ARGS)
  paneOpen = true
  // The surface grants focus only over an empty prompt box; while the command
  // runs, the box may still hold it. Ask again once the box is clear.
  $.clock.after(150, () => {
    if (paneOpen) void $.ui.open(OPEN_ARGS)
  })
}

// Called from the module's one session.start hook.
export async function startSettings($: Engine) {
  try {
    await $.command.register({
      name: SHORT_COMMAND,
      description: 'shark-overdrive settings: no arguments opens the pane; <field> <value> saves one to your user settings',
      argumentHint: '[field value]',
    })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${SHORT_COMMAND} not registered: ${String(error)}`)
  }
}

const save = async ($: Engine, values: Record<string, Value>) => saveToUser($, await pluginKey($), values)

const USAGE = [
  `Usage: /${SHORT_COMMAND}                      open the settings pane`,
  `       /${SHORT_COMMAND} <field> <value>      save one value to your user settings`,
  `Fields: ${FIELDS.map(f => `${f.key} (${f.choices.join('|')})`).join(', ')}`,
].join('\n')

// The answer to either command. No arguments: open the pane. Arguments: save
// one value without the pane (text steering).
const answer = async ($: Engine, e: CommandRunInput) => {
  const words = e.args.trim().split(/\s+/).filter(w => w !== '')
  if (words.length === 0) {
    await open($)
    return { text: 'shark-overdrive settings: the pane is open. ctrl+x tab gives it the keys; Esc closes it.' }
  }
  const [name, choice, place = 'user'] = words
  const field = FIELDS.find(f => f.key.toLowerCase() === (name ?? '').toLowerCase())
  if (field === undefined || choice === undefined || !field.choices.includes(choice)) return { text: USAGE }
  if (place === 'local' || place === 'project') {
    return { text: `Not saved: Claude Code does not read a mod's options from the ${place} settings. Leave out "${place}" to save to your user settings.` }
  }
  if (place !== 'user') return { text: USAGE }
  const problem = await save($, { [field.key]: fromChoice(field, choice) })
  return { text: problem !== '' ? problem : `Saved ${field.key} = ${choice} to your user settings. The mod reloads with it.` }
}

const closeOnTyping: Hook<'prompt.edit'> = async ($, e, next) => {
  if (paneOpen) {
    paneOpen = false
    try {
      await $.ui.close({ id: PANE })
    } catch {
      // Already closed by the person.
    }
  }
  return next(e)
}

// One key per field: 1-9, then letters (l p u s are left out; s saves).
const FIELD_KEYS = '123456789abcdefghijkmnoqrtvwyz'
export const fieldKey = (i: number) => FIELD_KEYS[i] ?? ''

const nextChoice = (field: Field, current: string) => {
  const at = field.choices.indexOf(current)
  return field.choices[(at + 1) % field.choices.length] ?? current
}

export const registerSettings = (on: On, options: PluginOptions) => {
  // Two names open the pane:
  // - `/shark-overdrive:settings` comes from commands/settings.md, read when the
  //   plugin loads (not at a hot reload of the module); this hook answers it in
  //   place of the file's text.
  // - `/shark-settings` is registered by the module at session.start
  //   (startSettings), so it exists after each reload.
  on('command.run', { command: COMMAND }, answer).catch(($, e, next) =>
    next.called ? next(e) : { text: 'shark-overdrive: the settings command failed; see the debug log.' },
  )
  on('command.run', { command: SHORT_COMMAND }, answer).catch(($, e, next) =>
    next.called ? next(e) : { text: 'shark-overdrive: the settings command failed; see the debug log.' },
  )

  // The person typed in the prompt: the pane steps aside.
  on('prompt.edit', closeOnTyping)

  // One key for each setting (1-9, then letters), s saves.
  // The look is in settings-view.tsx; this hook gathers the rows and the actions.
  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => {
    const el = $.ui.resolve(e)
    const I = iconSet(String(options.icons ?? 'nerd'))
    const width = Math.max(30, e.props.bodyColumns - 4)
    const redraw = () => $.ui.invalidate('ui.render')
    const nowOf = (field: Field) => asChoice(field, (options[field.key] as Value | undefined) ?? field.fallback)

    const onSave = async () => {
      const values = changedValues(options)
      if (Object.keys(values).length === 0) {
        message = 'Nothing to save: no value changed.'
        redraw()
        return
      }
      const problem = await save($, values)
      if (problem !== '') {
        // Keep the pane open, so the user sees why and can try again.
        message = problem
        redraw()
        return
      }
      // Saved: close at once and say what was saved.
      draft = {}
      paneOpen = false
      await $.ui.close({ id: PANE })
      $.ui.toast(`shark-overdrive: saved to your user settings: ${Object.keys(values).join(', ')}`)
    }

    const rows = FIELDS.map((field, i): SettingRow & { group: GroupName } => {
      const now = nowOf(field)
      const picked = draft[field.key] ?? now
      return {
        group: field.group,
        key: field.key,
        hotkey: fieldKey(i),
        label: field.label,
        choices: field.choices,
        picked,
        isChanged: picked !== now,
        source: sources[field.key] ?? 'default',
        onPress: () => {
          draft = { ...draft, [field.key]: nextChoice(field, picked) }
          message = ''
          redraw()
        },
      }
    })
    const changed = rows.filter(r => r.isChanged).length

    const saveData = {
      changed,
      message,
      onSave: () => void onSave(),
      onClose: () => {
        paneOpen = false
        void $.ui.close({ id: PANE })
      },
    }
    const { Box } = el
    return (
      <Box flexDirection="column" paddingX={1}>
        {settingsHeader(el, width + 2, e.props.isFocused, changed)}
        {(['look', 'panel', 'work'] as const).map(g => groupPanel(el, I, g, rows.filter(r => r.group === g), width))}
        {savePanel(el, I, saveData, width)}
      </Box>
    )
  })
}
