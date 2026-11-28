// The tests row of the Code health block: the pass and fail counts of the last
// test or gate command the session ran, read from that command's output, and
// the cap that failing tests put on the grade the block shows (owner,
// 2026-11-29). The kit's own grade (`health.mjs grade`, CI) does not change.

export type TestCounts = { passed: number; failed: number }

const sum = (text: string, re: RegExp) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0)
const has = (text: string, re: RegExp) => re.test(text)

// One reader for each runner's summary; the first that matches gives the counts.
const READERS: { name: string; test: RegExp; read: (t: string) => TestCounts }[] = [
  // node --test: "ℹ pass 5" and "ℹ fail 0", one pair for each file of the command.
  { name: 'node', test: /^ℹ (pass|fail) \d+$/m, read: t => ({ passed: sum(t, /^ℹ pass (\d+)$/gm), failed: sum(t, /^ℹ fail (\d+)$/gm) }) },
  // vitest: "Tests  2 failed | 118 passed (120)".
  {
    name: 'vitest',
    test: /^\s*Tests\s+(\d+ failed \| )?\d+ passed/m,
    read: t => ({ passed: sum(t, /^\s*Tests\s+(?:\d+ failed \| )?(\d+) passed/gm), failed: sum(t, /^\s*Tests\s+(\d+) failed/gm) }),
  },
  // jest: "Tests:       2 failed, 118 passed, 120 total".
  { name: 'jest', test: /^Tests:\s+/m, read: t => ({ passed: sum(t, /^Tests:.*?(\d+) passed/gm), failed: sum(t, /^Tests:.*?(\d+) failed/gm) }) },
  // pytest: "==== 3 failed, 120 passed in 1.20s ====".
  {
    name: 'pytest',
    test: /^=+ .*\d+ (passed|failed).* in [\d.]+s/m,
    read: t => ({ passed: sum(t, /^=+ .*?(\d+) passed/gm), failed: sum(t, /^=+ .*?(\d+) failed/gm) }),
  },
  // bun and `claude plugin test`: " 76 pass" and " 0 fail" on lines of their own.
  { name: 'bun', test: /^ \d+ pass$/m, read: t => ({ passed: sum(t, /^ (\d+) pass$/gm), failed: sum(t, /^ (\d+) fail$/gm) }) },
  // go test -v: one "--- PASS:" or "--- FAIL:" line for each test.
  { name: 'go', test: /^\s*--- (PASS|FAIL): /m, read: t => ({ passed: (t.match(/^\s*--- PASS: /gm) ?? []).length, failed: (t.match(/^\s*--- FAIL: /gm) ?? []).length }) },
]

/** The pass and fail counts in a test command's output, or null when no known summary is in it. */
export function testCounts(output: string): TestCounts | null {
  const reader = READERS.find(r => has(output, r.test))
  return reader === undefined ? null : reader.read(output)
}

// The kit's grade bands, best first (skills/code-health/scripts/grade.mjs).
const ORDER = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F']
export const TEST_CAP = 'C'

/** `grade` capped at C while tests fail; a worse grade, or an unknown one, stays. */
export function capGrade(grade: string, failing: number): string {
  if (failing <= 0) return grade
  const at = ORDER.indexOf(grade)
  return at !== -1 && at < ORDER.indexOf(TEST_CAP) ? TEST_CAP : grade
}
