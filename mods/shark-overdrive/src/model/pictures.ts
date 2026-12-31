/** The reader's setting: `auto` draws pictures only in kitty and Ghostty, `typeset` in each terminal that can scroll them, `text` never. */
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

/** The environment values that name the terminal. `lcTerminal` is `LC_TERMINAL`, which iTerm2 sets and tmux keeps. */
export type Terminal = { program: string; term: string; lcTerminal: string }

/** Tells whether the terminal is iTerm2, also through tmux. */
export const isIterm = ({ program, term, lcTerminal }: Terminal) =>
  program.toLowerCase() === 'iterm.app' || (lcTerminal.toLowerCase() === 'iterm2' && !quietTerminal(program.toLowerCase(), term.toLowerCase()))

/**
 * Tells whether the reader may draw page pictures, which scroll with the transcript.
 * It is false in iTerm2, which gets each picture again on every scroll step and shows none that is partly in view.
 */
export const pagesAllowed = (mode: ReaderMode, terminal: Terminal) => !isIterm(terminal) && picturesAllowed(mode, terminal.program, terminal.term)
