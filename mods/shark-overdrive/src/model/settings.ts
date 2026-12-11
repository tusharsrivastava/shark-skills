/** The fields of the settings pane: what each one is called, groups under, offers and defaults to. */
export type GroupName = 'look' | 'panel' | 'work' | 'music'

export type Value = string | boolean | number

export type Field = {
  key: string
  label: string
  group: GroupName
  kind: 'pick' | 'toggle' | 'number'
  choices: readonly string[]
  fallback: Value
  /** `true`: any string is a valid value, and `choices` only lists the ones that the pane offers. */
  anyText?: true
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
  { key: 'dockSections', label: 'Blocks', group: 'panel', kind: 'pick', choices: ['session,health,waiting', 'session,waiting,health', 'health,waiting,session', 'waiting,health,session', 'waiting,session', 'waiting,health,lanes,session'], fallback: 'session,health,waiting', anyText: true },
  { key: 'reader', label: 'Document reader', group: 'work', kind: 'pick', choices: ['auto', 'typeset', 'text'], fallback: 'auto' },
  { key: 'readerShowFiles', label: 'Show files in it', group: 'work', kind: 'toggle', choices: ['on', 'off'], fallback: true },
  { key: 'renderDiagrams', label: 'Draw diagrams', group: 'work', kind: 'toggle', choices: ['on', 'off'], fallback: true },
  { key: 'music', label: 'Music player', group: 'music', kind: 'toggle', choices: ['on', 'off'], fallback: false },
  { key: 'musicPlaylist', label: 'Playlist', group: 'music', kind: 'pick', choices: ['lofijazz:the-whole-night'], fallback: 'lofijazz:the-whole-night', anyText: true },
  { key: 'musicCache', label: 'Cache (MB)', group: 'music', kind: 'pick', choices: ['off', '50', '100', '200'], fallback: '200' },
  { key: 'musicView', label: 'View', group: 'music', kind: 'pick', choices: ['full', 'compact'], fallback: 'full' },
  { key: 'awayJudgeModel', label: 'Away judge model', group: 'work', kind: 'pick', choices: ['opus', 'sonnet', 'haiku'], fallback: 'opus', anyText: true },
  { key: 'slack', label: 'Slack channel', group: 'work', kind: 'toggle', choices: ['on', 'off'], fallback: false },
  { key: 'slackOwner', label: 'Slack owner', group: 'work', kind: 'pick', choices: [''], fallback: '', anyText: true },
  { key: 'slackChannels', label: 'Slack channels', group: 'work', kind: 'pick', choices: [''], fallback: '', anyText: true },
  { key: 'slackAllow', label: 'Slack allow list', group: 'work', kind: 'pick', choices: [''], fallback: '', anyText: true },
  { key: 'slackApprovers', label: 'Slack approvers', group: 'work', kind: 'pick', choices: [''], fallback: '', anyText: true },
  { key: 'slackParallel', label: 'Slack requests at once', group: 'work', kind: 'number', choices: ['1', '2', '3', '4'], fallback: 2 },
  { key: 'slackTriageSkills', label: 'Slack triage skills', group: 'work', kind: 'pick', choices: [''], fallback: '', anyText: true },
]

export const asChoice = (field: Field, value: Value) => (field.kind === 'toggle' ? (value ? 'on' : 'off') : String(value))
export const fromChoice = (field: Field, choice: string): Value =>
  field.kind === 'toggle' ? choice === 'on' : field.kind === 'number' ? Number(choice) : choice

/** The key of the board button that switches the music view. The settings feature hears its press. */
export const MUSIC_VIEW_BUTTON = 'music-view'

/** One hotkey for each field: 1-9, then letters. The keys l, p, u and s are not in it. */
export const FIELD_KEYS = '123456789abcdefghijkmnoqrtvwyz'
export const fieldKey = (i: number) => FIELD_KEYS[i] ?? ''

export const nextChoice = (field: Field, current: string) => {
  const at = field.choices.indexOf(current)
  return field.choices[(at + 1) % field.choices.length] ?? current
}

/** Gives the value of a field from a raw option: the option when its type and choice are valid, else the field's default. */
/**
 * Reads the limit of Slack requests that one session works on at once.
 *
 * @param raw - The option value.
 * @returns 2 for an absent value; else the whole number, at least 1.
 *
 * @example
 * parallelOf(undefined) // 2
 * parallelOf(0) // 1
 */
export const parallelOf = (raw: unknown): number => (raw === undefined ? 2 : typeof raw === 'number' && raw >= 1 ? Math.floor(raw) : 1)

export const valueOf = (field: Field, raw: unknown): Value => {
  if (field.kind === 'toggle') return typeof raw === 'boolean' ? raw : field.fallback
  if (field.kind === 'number') return typeof raw === 'number' ? raw : field.fallback
  if (typeof raw !== 'string') return field.fallback
  return field.anyText === true || field.choices.includes(raw) ? raw : field.fallback
}
