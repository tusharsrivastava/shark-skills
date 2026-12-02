import type { TestRun } from '../../types'
export const isRedRun = (t: TestRun | null) => t !== null && ((t.failed ?? 0) > 0 || t.failing === true)
export const isOldRun = (t: TestRun) => t.state === 'stale' || (t.cut === true && t.exit !== 'ok')

/** Whether the code is green from runs of some tests only (D-20261201-dfbb). */
export const isPartial = (t: TestRun) => t.state === 'green' && t.coverage === 'partial'
