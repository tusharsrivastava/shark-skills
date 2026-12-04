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
