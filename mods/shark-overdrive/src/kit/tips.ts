import { findHealthScript } from './locate'
import { OVERDRIVE_TIPS } from './tips-overdrive'
import { EMPTY_HISTORY, type TipEntry, type TipHistory } from './tip-pick'
import type { EngineInterface as Engine } from 'claude-code'

type KitTips = { entries?: TipEntry[]; tips?: string[] }

/** The kit tips as entries: the `entries` of `health.mjs tips --json`, or entries made from the texts of an older kit. */
const kitEntries = (out: KitTips): TipEntry[] =>
  out.entries ?? (out.tips ?? []).map((text, i) => ({ id: `shark.rule-${i}`, text, priority: 0, cooldownSessions: 0 }))

/** Reads the tips that the spinner shows: the kit tips, then the tips of the add-on; the add-on tips alone without the kit. */
export async function readTips($: Engine): Promise<TipEntry[]> {
  try {
    const script = await findHealthScript($)
    if (script === null) return [...OVERDRIVE_TIPS]
    const ran = await $.process.run(['node', script, 'tips', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return [...kitEntries(JSON.parse(ran.stdout) as KitTips), ...OVERDRIVE_TIPS]
  } catch {
    return [...OVERDRIVE_TIPS]
  }
}

const HISTORY_KEY = 'tip-history'

const isHistory = (value: unknown): value is TipHistory =>
  typeof value === 'object' && value !== null && Number.isInteger((value as TipHistory).session) && Number.isInteger((value as TipHistory).seq) && typeof (value as TipHistory).shown === 'object'

/** The tip history that the sessions of this user share, from the store of the mod; an empty one when none or broken. */
export async function loadTipHistory($: Engine): Promise<TipHistory> {
  try {
    const value = await $.store.get(HISTORY_KEY)
    return isHistory(value) ? value : EMPTY_HISTORY
  } catch {
    return EMPTY_HISTORY
  }
}

/** Saves the tip history; a store that cannot take the write keeps the old history, and the tip still shows. */
export async function saveTipHistory($: Engine, history: TipHistory): Promise<void> {
  try {
    await $.store.set(HISTORY_KEY, history)
  } catch {}
}
