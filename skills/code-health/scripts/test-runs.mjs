/**
 * Test runs, for shark:code-health: is a shell command a test run, and what pass and fail counts does its output
 * give. The hook hooks/test-results.mjs records the last run (health.mjs recordTestRun), and `health.mjs grade` adds
 * it to the grade: failing tests cap the overall grade at C (owner decision 2026-11-29). Before, the side pane read
 * the counts itself, so the pane and the CLI grade could disagree.
 */

const sum = (text, re) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
const count = (text, re) => (text.match(re) ?? []).length;

// One reader for each runner's summary; the first that matches gives the counts.
const READERS = [
  // node --test: "ℹ pass 5" and "ℹ fail 0", one pair for each file of the command.
  { test: /^ℹ (pass|fail) \d+$/m, read: (t) => ({ passed: sum(t, /^ℹ pass (\d+)$/gm), failed: sum(t, /^ℹ fail (\d+)$/gm) }) },
  // TAP (node --test-reporter=tap, tap, many runners): "# pass 4" and "# fail 2", last in the output.
  { test: /^# (pass|fail) \d+$/m, read: (t) => ({ passed: sum(t, /^# pass (\d+)$/gm), failed: sum(t, /^# fail (\d+)$/gm) }) },
  // vitest: "Tests  2 failed | 118 passed (120)".
  {
    test: /^\s*Tests\s+(\d+ failed \| )?\d+ passed/m,
    read: (t) => ({ passed: sum(t, /^\s*Tests\s+(?:\d+ failed \| )?(\d+) passed/gm), failed: sum(t, /^\s*Tests\s+(\d+) failed/gm) }),
  },
  // jest: "Tests:       2 failed, 118 passed, 120 total".
  { test: /^Tests:\s+/m, read: (t) => ({ passed: sum(t, /^Tests:.*?(\d+) passed/gm), failed: sum(t, /^Tests:.*?(\d+) failed/gm) }) },
  // pytest: "==== 3 failed, 120 passed in 1.20s ====".
  { test: /^=+ .*\d+ (passed|failed).* in [\d.]+s/m, read: (t) => ({ passed: sum(t, /^=+ .*?(\d+) passed/gm), failed: sum(t, /^=+ .*?(\d+) failed/gm) }) },
  // bun and `claude plugin test`: " 76 pass" and " 0 fail" on lines of their own.
  { test: /^ \d+ pass$/m, read: (t) => ({ passed: sum(t, /^ (\d+) pass$/gm), failed: sum(t, /^ (\d+) fail$/gm) }) },
  // go test -v: one "--- PASS:" or "--- FAIL:" line for each test.
  { test: /^\s*--- (PASS|FAIL): /m, read: (t) => ({ passed: count(t, /^\s*--- PASS: /gm), failed: count(t, /^\s*--- FAIL: /gm) }) },
];

/** The pass and fail counts in a test command's output, or null when no known summary is in it. */
export function testCounts(output) {
  const reader = READERS.find((r) => r.test.test(output));
  return reader === undefined ? null : reader.read(output);
}

// The lines that mark one failed test in the common runners: Node's spec (✖, but not the header of its failing
// list), TAP (not ok), pytest's short summary (FAILED), go test -v (--- FAIL:), vitest and jest (FAIL).
const FAILURE = /^\s*(✖ (?!failing tests:)|not ok \d+|FAILED |--- FAIL: |FAIL\s)/m;

/**
 * What the output of one test run says (decision D-20261129-29e5): the exact counts when a summary is in it; else a
 * run that is not counted (`cut`, the summary was cut by `| tail` or `| grep`), which is `failing` when a failure
 * marker is still there. A cut run is recorded too, so that an older green run never stands for it.
 */
export function readTestRun(output) {
  const counts = testCounts(output);
  return counts ?? { passed: null, failed: null, cut: true, failing: FAILURE.test(output) };
}

// Test runners, matched at the start of one command step.
const RUNNERS = [
  [/^node\b.*\s--test\b/, "node --test"],
  [/^(npx\s+)?(pytest|vitest|jest|mocha)\b/, "$2"],
  [/^go\s+test\b/, "go test"],
  [/^cargo\s+test\b/, "cargo test"],
  [/^(npm|pnpm|yarn)(\s+run)?\s+test\b/, "$1 test"],
  [/^bun\s+test\b/, "bun test"],
  [/^claude\s+plugin\s+test\b/, "claude plugin test"],
  [/^make\s+(fast|test|check)\b/, "make $1"],
];

/** The command without the bodies of its heredocs: a runner name inside a heredoc is text, not a run. */
function withoutHeredocs(command) {
  const out = [];
  let end = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    out.push(line);
    end = /<<-?\s*['"]?(\w+)['"]?/.exec(line)?.[1] ?? null;
  }
  return out.join("\n");
}

const stepsOf = (command) =>
  withoutHeredocs(command)
    .split(/&&|\|\||;|\n|\|/)
    .map((step) =>
      step
        .trim()
        .replace(/^(time\s+)?((\w+=\S*)\s+)*/, "")
        .replace(/^((uv|poetry|pipenv|pdm|hatch)\s+run|bundle\s+exec)\s+/, "")
        .trim(),
    )
    .filter((step) => step !== "" && !/^cd\b/.test(step));

/**
 * The name of the test run that a shell command starts: the key of a `## Commands` row whose command starts a step
 * (`rows`: { key, command } each), else a known runner; null when the command runs no tests.
 */
export function testCommand(command, rows = []) {
  for (const step of stepsOf(command)) {
    const keyed = rows.find((r) => step.startsWith(r.command));
    if (keyed) return keyed.key;
    for (const [pattern, name] of RUNNERS) {
      const m = pattern.exec(step);
      if (m) return name.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? "");
    }
  }
  return null;
}
