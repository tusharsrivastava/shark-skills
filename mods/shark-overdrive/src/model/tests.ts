/** The one look of a test answer: the gate row and the tests row both take their mark from it. */
import type { TestRun } from '../../types'

const MARK = { red: 'error', old: 'warn', partial: 'half', green: 'ok' } as const

/**
 * Gives the icon name of the kit's test answer, from its verdict.
 *
 * @param run - The run that the kit's `testAnswer` gives, with its verdict.
 * @example testMark({ command: 'npm test', passed: 1, failed: 0, at: 1, state: 'green', verdict: 'green' }) // 'ok'
 */
export const testMark = (run: TestRun): (typeof MARK)[keyof typeof MARK] => MARK[run.verdict ?? 'old']
