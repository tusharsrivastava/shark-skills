/**
 * One spinner tip in the entry shape of the `spinnerTipsOverride` setting: an id, one line of text, a priority from
 * -10 to 10 and a cooldown in sessions.
 */
export type TipEntry = { id: string; text: string; priority: number; cooldownSessions: number; category?: string }

/** When each tip last showed: the session number and the show number, counted by the mod. */
export type TipHistory = { session: number; seq: number; shown: Record<string, { session: number; seq: number }> }

export const EMPTY_HISTORY: TipHistory = { session: 0, seq: 0, shown: {} }

/**
 * The history at the start of a new session: the next session number, with only the tips that still exist.
 *
 * @param history - The history of the last session.
 * @param ids - The ids of the tips of this session.
 * @returns The history to pick from in this session.
 * @example
 * nextSession(EMPTY_HISTORY, ['shark.a01']) // { session: 1, seq: 0, shown: {} }
 */
export function nextSession(history: TipHistory, ids: readonly string[]): TipHistory {
  const shown = Object.fromEntries(Object.entries(history.shown).filter(([id]) => ids.includes(id)))
  return { session: history.session + 1, seq: history.seq, shown }
}

const isWaiting = (entry: TipEntry, history: TipHistory) => {
  const last = history.shown[entry.id]
  return last !== undefined && history.session - last.session < entry.cooldownSessions
}

/**
 * Picks the tip to show now, as the engine picks its catalog tips: the one unshown the longest, ties to the higher
 * priority, then to the order. A tip that waits for its cooldown is no candidate.
 *
 * @param entries - The tips, in catalog order.
 * @param history - The history of this session.
 * @returns The tip and the history after it, or null when no tip is a candidate.
 * @example
 * pickTip([{ id: 'a', text: 'A', priority: 0, cooldownSessions: 0 }], nextSession(EMPTY_HISTORY, ['a']))
 */
export function pickTip(entries: readonly TipEntry[], history: TipHistory): { entry: TipEntry; history: TipHistory } | null {
  const rank = (entry: TipEntry) => history.shown[entry.id]?.seq ?? -1
  const candidates = entries.map((entry, order) => ({ entry, order })).filter(({ entry }) => !isWaiting(entry, history))
  candidates.sort((x, y) => rank(x.entry) - rank(y.entry) || y.entry.priority - x.entry.priority || x.order - y.order)
  const first = candidates[0]
  if (first === undefined) return null
  const seq = history.seq + 1
  return { entry: first.entry, history: { ...history, seq, shown: { ...history.shown, [first.entry.id]: { session: history.session, seq } } } }
}
