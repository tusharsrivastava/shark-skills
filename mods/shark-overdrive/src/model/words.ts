// Spinner verbs. One verb per engine word, so a turn keeps one verb.
export const VERBS = ['Circling', 'Tracking', 'Cruising', 'Diving', 'Sounding', 'Surfacing', 'Schooling', 'Sweeping']
// The line that closes a turn ("Baked for 3s") takes the past tense.
export const PAST = ['Circled', 'Tracked', 'Cruised', 'Dove', 'Sounded', 'Surfaced', 'Schooled', 'Swept']

export const wordHash = (word: string) => {
  let hash = 0
  for (const ch of word) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash
}
export const verbFor = (word: string, step: number) => VERBS[(wordHash(word) + step) % VERBS.length] ?? word
export const pastFor = (word: string) => PAST[wordHash(word) % PAST.length] ?? word

// Tips: the shark working rules, one line each.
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
