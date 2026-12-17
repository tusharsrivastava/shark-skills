/**
 * The settings pane, opened by `/shark-overdrive:settings` and `/shark-settings`.
 * It shows each field with its value now and its source, and saves the picked values to the user settings.
 */
import type { CommandRunInput, EngineInterface as Engine, Hook, On, PluginOptions } from 'claude-code'
import { iconSet } from '../../ui/icons'
import { groupPanel, savePanel, settingsHeader, type SettingRow, type Source } from '../../views/settings'
import { FIELDS, MUSIC_VIEW_BUTTON, asChoice, fieldKey, fromChoice, nextChoice, valueOf, type Field, type GroupName, type Value } from '../../model/settings'
import { pluginKey, readSources, saveToUser } from './store'

const PANE = 'shark-overdrive-settings'
const COMMAND = 'shark-overdrive:settings'
const SHORT_COMMAND = 'shark-settings'

let draft: Record<string, string> = {}
let sources: Record<string, Source> = {}
let message = ''

const changedValues = (options: PluginOptions) => {
  const out: Record<string, Value> = {}
  for (const field of FIELDS) {
    const now = asChoice(field, (options[field.key] as Value | undefined) ?? field.fallback)
    const picked = draft[field.key] ?? now
    if (picked !== now) out[field.key] = fromChoice(field, picked)
  }
  return out
}

let paneOpen = false
const FOCUS_RETRY_MS = 150
const OPEN_ARGS = { id: PANE, title: 'shark settings', focus: true, closeOnEscape: true, columns: 84, backgroundColor: 'transparent' } as const

const open = async ($: Engine) => {
  draft = {}
  message = ''
  sources = await readSources($)
  await $.ui.open(OPEN_ARGS)
  paneOpen = true
  $.clock.after(FOCUS_RETRY_MS, () => {
    if (paneOpen) void $.ui.open(OPEN_ARGS)
  })
}

/** Registers the `/shark-settings` command. The module's session.start hook calls it. */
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

/** Writes the other value of `musicView`. The press of the board button and the key `z` come here, and the engine reloads the mod. */
async function toggleMusicView($: Engine, options: PluginOptions) {
  const field = FIELDS.find(f => f.key === 'musicView')!
  const problem = await save($, { musicView: nextChoice(field, String(valueOf(field, options.musicView))) })
  if (problem !== '') $.ui.toast(`shark-overdrive: ${problem}`)
}

const USAGE = [
  `Usage: /${SHORT_COMMAND}                      open the settings pane`,
  `       /${SHORT_COMMAND} <field> <value>      save one value to your user settings`,
  `Fields: ${FIELDS.map(f => `${f.key} (${f.kind === 'text' ? 'text' : f.choices.join('|')})`).join(', ')}`,
].join('\n')

const PLACES = ['user', 'local', 'project']

/** Splits the words after the field name into the value and the place; a text field's value is all the words but a last place word. */
const valueAndPlace = (field: Field, rest: string[]) => {
  if (field.kind !== 'text') return { choice: rest[0], place: rest[1] ?? 'user' }
  const hasPlace = rest.length > 1 && PLACES.includes(rest[rest.length - 1] ?? '')
  const words = hasPlace ? rest.slice(0, -1) : rest
  return { choice: words.length > 0 ? words.join(' ') : undefined, place: hasPlace ? rest[rest.length - 1]! : 'user' }
}

const isValid = (field: Field, choice: string) => field.kind === 'text' || field.choices.includes(choice)

const answer = async ($: Engine, e: CommandRunInput) => {
  const words = e.args.trim().split(/\s+/).filter(w => w !== '')
  if (words.length === 0) {
    await open($)
    return { text: 'settings: the pane is open. ctrl+x tab gives it the keys; Esc closes it.' }
  }
  const [name, ...rest] = words
  const field = FIELDS.find(f => f.key.toLowerCase() === (name ?? '').toLowerCase())
  if (field === undefined) return { text: USAGE }
  const { choice, place } = valueAndPlace(field, rest)
  if (choice === undefined || !isValid(field, choice)) return { text: USAGE }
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
    } catch {}
  }
  return next(e)
}

/**
 * Registers the settings commands, the prompt hook that closes the pane and the pane render.
 * `/shark-overdrive:settings` comes from commands/settings.md. `/shark-settings` comes from `startSettings`.
 */
export const registerSettings = (on: On, options: PluginOptions) => {
  on('command.run', { command: COMMAND }, answer).catch(($, e, next) =>
    next.called ? next(e) : { text: 'the settings command failed; see the debug log.' },
  )
  on('command.run', { command: SHORT_COMMAND }, answer).catch(($, e, next) =>
    next.called ? next(e) : { text: 'the settings command failed; see the debug log.' },
  )

  on('prompt.edit', closeOnTyping)
  on('ui.press', { element: MUSIC_VIEW_BUTTON }, async ($, e, next) => {
    const result = await next(e)
    await toggleMusicView($, options)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => {
    const el = $.ui.resolve(e)
    const I = iconSet(String(options.icons ?? 'nerd'))
    const width = Math.max(30, e.props.bodyColumns - 6)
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
        message = problem
        redraw()
        return
      }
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
        onPress: field.kind === 'text' ? () => void $.ui.focus({ requestId: PANE, key: `text-${field.key}` }) : () => {
          draft = { ...draft, [field.key]: nextChoice(field, picked) }
          message = ''
          redraw()
        },
        onText: field.kind === 'text' ? (value: string) => {
          draft = { ...draft, [field.key]: value }
          message = ''
          redraw()
        } : undefined,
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
        {settingsHeader(el, width + 4, e.props.isFocused, changed)}
        {(['look', 'panel', 'work', 'music'] as const).map(g => groupPanel(el, I, g, rows.filter(r => r.group === g), width))}
        {savePanel(el, I, saveData, width)}
      </Box>
    )
  })
}
