// Icons of the side panel. `nerd`: Nerd Font glyphs (a patched font is needed);
// `plain`: Unicode that every terminal font draws. The `icons` setting picks one.

const NERD = {
  waiting: '\u{f059}',
  health: '\u{f21e}',
  lanes: '\u{f0c0}',
  session: '\u{f120}',
  quality: '\u{f121}',
  architecture: '\u{f0e8}',
  security: '\u{f132}',
  issues: '\u{f188}',
  live: '\u{f0e7}',
  ok: '\u{f00c}',
  warn: '\u{f071}',
  error: '\u{f057}',
  off: '\u{f1e6}',
  clock: '\u{f017}',
  since: '\u{f1da}', // history: the session range of the health review
  tools: '\u{f0ad}',
  gate: '\u{f0c3}',
  changed: '\u{f044}',
  branch: '\u{e725}',
  next: '\u{f061}',
  running: '\u{f110}',
  todo: '\u{f096}',
  done: '\u{f046}',
  image: '\u{f03e}',
  code: '\u{f121}',
  look: '\u{f1fc}',
  dock: '\u{f0db}',
  save: '\u{f0c7}',
} as const

const PLAIN: Record<keyof typeof NERD, string> = {
  waiting: '?',
  health: '♥',
  lanes: '≡',
  session: '›',
  quality: '◇',
  architecture: '▦',
  security: '◈',
  issues: '✱',
  live: '↯',
  ok: '✓',
  warn: '!',
  error: '✗',
  off: '○',
  clock: '◷',
  since: '↺',
  tools: '⚒',
  gate: '⚑',
  changed: '±',
  branch: '⎇',
  next: '→',
  running: '◌',
  todo: '☐',
  done: '☑',
  image: '▣',
  code: '‹›',
  look: '◐',
  dock: '▥',
  save: '⤓',
}

export type Icons = Record<keyof typeof NERD, string>

export const iconSet = (name: string): Icons => (name === 'plain' ? PLAIN : NERD)
