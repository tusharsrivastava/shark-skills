/** The reader's setting: `auto` draws pictures only in terminals that draw without asking, `typeset` always, `text` never. */
export type ReaderMode = 'auto' | 'typeset' | 'text'

const quietTerminal = (program: string, term: string) => program === 'ghostty' || term.includes('kitty') || term.includes('ghostty')

/**
 * Tells whether pictures may go out to the terminal.
 *
 * @param mode - The reader setting.
 * @param termProgram - The `TERM_PROGRAM` value, any case. Example: `ghostty`.
 * @param term - The `TERM` value, any case. Example: `xterm-kitty`.
 * @example
 * ```ts
 * picturesAllowed('auto', '', 'xterm-kitty') // true
 * picturesAllowed('text', 'ghostty', '') // false
 * ```
 */
export function picturesAllowed(mode: ReaderMode, termProgram: string, term: string): boolean {
  if (mode === 'text') return false
  if (mode === 'typeset') return true
  return quietTerminal(termProgram.toLowerCase(), term.toLowerCase())
}
