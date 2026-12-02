/** Rules that read the kit's last test run. */
import type { TestRun } from '../../types'

/** Tells whether the run shows a failure. */
export const isRedRun = (t: TestRun | null) => t !== null && ((t.failed ?? 0) > 0 || t.failing === true)
/** Tells whether the run is stale or has a cut summary without an ok exit. */
export const isOldRun = (t: TestRun) => t.state === 'stale' || (t.cut === true && t.exit !== 'ok')

/** Tells whether the code is green from runs of some tests only (D-20261201-dfbb). */
export const isPartial = (t: TestRun) => t.state === 'green' && t.coverage === 'partial'
