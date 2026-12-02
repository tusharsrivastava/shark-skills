/** The fields of the settings pane: what each one is called, groups under, offers and defaults to. */
export type GroupName = 'look' | 'panel' | 'work'

export type Value = string | boolean | number

export type Field = {
  key: string
  label: string
  group: GroupName
  kind: 'pick' | 'toggle' | 'number'
  choices: readonly string[]
  fallback: Value
}

/** The fields in the order the pane shows them: by group, each group's keys in a run. */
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

export const asChoice = (field: Field, value: Value) => (field.kind === 'toggle' ? (value ? 'on' : 'off') : String(value))
export const fromChoice = (field: Field, choice: string): Value =>
  field.kind === 'toggle' ? choice === 'on' : field.kind === 'number' ? Number(choice) : choice

/** One hotkey for each field: 1-9, then letters. The keys l, p, u and s are not in it. */
export const FIELD_KEYS = '123456789abcdefghijkmnoqrtvwyz'
export const fieldKey = (i: number) => FIELD_KEYS[i] ?? ''

export const nextChoice = (field: Field, current: string) => {
  const at = field.choices.indexOf(current)
  return field.choices[(at + 1) % field.choices.length] ?? current
}
