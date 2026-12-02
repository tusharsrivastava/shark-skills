import { table } from '../ui/panel'
// A small line highlighter for code blocks in the reader: comments, strings,
// numbers and keywords, for the languages a spec usually holds. Pure functions.
// The colours follow the theme's code roles: keywords accent, strings success,
// literals pro, comments muted.

export type Token = { text: string; kind: 'plain' | 'keyword' | 'string' | 'number' | 'comment' }

const JS = 'const let var function return if else for while do switch case break continue import export from as default class new await async type interface extends implements enum throw try catch finally typeof instanceof in of true false null undefined this void'
const PY = 'def return if elif else for while import from as class with try except finally raise lambda pass yield async await and or not in is None True False self global'
const GO = 'func package import return if else for range var const type struct interface map chan go defer select switch case break continue nil true false'
const SH = 'if then else elif fi for while do done case esac function export local return in echo exit set'
const SQL = 'select from where join left right inner outer on group by order having insert into values update set delete create table index primary key foreign references not null and or as limit'
const DATA = 'true false null'

const LANGS: Record<string, { words: string; hash: boolean; slash: boolean; dash: boolean }> = {
  js: { words: JS, hash: false, slash: true, dash: false },
  ts: { words: JS, hash: false, slash: true, dash: false },
  py: { words: PY, hash: true, slash: false, dash: false },
  go: { words: GO, hash: false, slash: true, dash: false },
  sh: { words: SH, hash: true, slash: false, dash: false },
  sql: { words: SQL, hash: false, slash: false, dash: true },
  data: { words: DATA, hash: true, slash: false, dash: false },
}

const ALIAS: Record<string, string> = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', typescript: 'ts', tsx: 'ts',
  python: 'py', golang: 'go', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
  json: 'data', yaml: 'data', yml: 'data', toml: 'data',
}

/** The highlighter rules for a fence language, or null to draw it plain. */
export const langOf = (lang: string) => LANGS[ALIAS[lang] ?? lang] ?? null

type Lexer = { words: Set<string>; comments: string[]; caseless: boolean }

const STRING = /^("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?)/
const NUMBER = /^\d+(?:\.\d+)?\b/
const WORD = /^[A-Za-z_][\w$]*/

/** The token at the start of `rest`, or one plain character. `afterWord`: a digit then continues a name. */
function nextToken(rest: string, lx: Lexer, afterWord: boolean): Token {
  if (lx.comments.some(c => rest.startsWith(c))) return { text: rest, kind: 'comment' }
  const str = STRING.exec(rest)
  if (str !== null) return { text: str[0], kind: 'string' }
  const num = afterWord ? null : NUMBER.exec(rest)
  if (num !== null) return { text: num[0], kind: 'number' }
  const word = WORD.exec(rest)
  if (word === null) return { text: rest[0] ?? '', kind: 'plain' }
  return { text: word[0], kind: lx.words.has(lx.caseless ? word[0].toLowerCase() : word[0]) ? 'keyword' : 'plain' }
}

/** One line as tokens; runs of plain text join. Unknown languages give one plain token. */
export function tokens(line: string, lang: string): Token[] {
  const rules = langOf(lang)
  if (rules === null) return [{ text: line, kind: 'plain' }]
  const lx: Lexer = {
    words: new Set(rules.words.split(' ')),
    comments: [rules.slash ? '//' : '', rules.hash ? '#' : '', rules.dash ? '--' : ''].filter(Boolean),
    caseless: rules === LANGS.sql,
  }
  const out: Token[] = []
  for (let i = 0; i < line.length; ) {
    const last = out[out.length - 1]
    const t = nextToken(line.slice(i), lx, last !== undefined && last.kind === 'plain' && /\w$/.test(last.text))
    if (t.kind === 'plain' && last?.kind === 'plain') last.text += t.text
    else out.push({ ...t })
    i += t.text.length
  }
  return out
}
