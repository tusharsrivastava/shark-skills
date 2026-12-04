/** Short text helpers of the side panel. */

/** Cuts `s` to `width` columns with an ellipsis. */
export const fit = (s: string, width: number) => (s.length > width ? `${s.slice(0, Math.max(1, width - 1))}…` : s)

/** "18 s" under a minute, else "3 min". */
export const seconds = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)

/** Whole minutes: "4 min". */
export const minutes = (ms: number) => `${Math.max(0, Math.floor(ms / 60_000))} min`

/** "12s ago", "4m ago", "2h ago". */
export const ago = (at: number) => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

/** "shark:code-writer" -> "code-writer". */
export const laneName = (type: string) => type.replace(/^shark:/, '')

/** Gives the short name of a model id: "claude-opus-5-5" gives "Opus 5.5". Any other name stays as it is. */
export const prettyModel = (id: string) => {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(id)
  if (m === null) return id
  const family = m[1] ?? ''
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${m[2]}.${m[3]}`
}
