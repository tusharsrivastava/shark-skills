const VERBS = ['Circling', 'Tracking', 'Cruising', 'Diving', 'Sounding', 'Surfacing', 'Schooling', 'Sweeping']
const PAST = ['Circled', 'Tracked', 'Cruised', 'Dove', 'Sounded', 'Surfaced', 'Schooled', 'Swept']

const wordHash = (word: string) => {
  let hash = 0
  for (const ch of word) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash
}
/** Gives the spinner verb for an engine word. The verb moves on with `step`. */
export const verbFor = (word: string, step: number) => VERBS[(wordHash(word) + step) % VERBS.length] ?? word
/** Gives the past-tense verb for the line that closes a turn. */
export const pastFor = (word: string) => PAST[wordHash(word) % PAST.length] ?? word

/** The shark working rules, one line each. */
export const TIPS = [
  'shark: never git stash. A stash in a shared tree takes the work of another agent.',
  'shark: never --no-verify. The hooks are the gate.',
  'shark: one reason for each commit. A refactor never shares a commit with a behaviour change.',
  'shark: run the scoped gate for each change; the full gate one time, last.',
  'shark: a known defect gets a failing regression test first, then the fix.',
  'shark: measure a baseline before you add complexity.',
  'shark: a report names the gate that ran and each file not committed.',
  'shark: ask the design question before the build, with one recommendation.',
]
