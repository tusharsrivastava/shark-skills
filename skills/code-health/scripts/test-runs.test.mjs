import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readTestRuns } from "./test-runs.mjs";

// `npm test` can print any summary, so it reads each format.
const readTestRun = (output) => {
  const { passed, failed, cut, failing } = readTestRuns("npm test", output)[0];
  return cut ? { passed, failed, cut, failing } : { passed, failed };
};
const testCounts = (output) => {
  const run = readTestRun(output);
  return run.cut ? null : run;
};
const testCommand = (command, rows) => readTestRuns(command, "", rows)[0]?.name ?? null;

// Owner decision 2026-11-29: the kit owns the test results and their cap on the grade, so the side pane and
// `health.mjs grade` read one source. These readers moved here from the pane (test-counts.ts).

describe("testCounts", () => {
  test("node --test: the ℹ lines, added up over the files of one command", () => {
    assert.deepEqual(testCounts("ℹ tests 5\nℹ pass 5\nℹ fail 0\n"), { passed: 5, failed: 0 });
    assert.deepEqual(testCounts("ℹ pass 37\nℹ fail 0\nℹ pass 19\nℹ fail 2\n"), { passed: 56, failed: 2 });
  });
  test("pytest, vitest, jest", () => {
    assert.deepEqual(testCounts("==== 3 failed, 120 passed, 2 skipped in 1.20s ===="), { passed: 120, failed: 3 });
    assert.deepEqual(testCounts("======= 42 passed in 0.31s ======="), { passed: 42, failed: 0 });
    assert.deepEqual(testCounts(" Test Files  1 failed | 9 passed (10)\n      Tests  2 failed | 118 passed (120)"), { passed: 118, failed: 2 });
    assert.deepEqual(testCounts("Tests:       2 failed, 118 passed, 120 total"), { passed: 118, failed: 2 });
  });
  test("bun and claude plugin test; go test -v", () => {
    assert.deepEqual(testCounts(" 76 pass\n 0 fail\n"), { passed: 76, failed: 0 });
    assert.deepEqual(testCounts("--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n--- PASS: TestC (0.00s)\nFAIL\n"), { passed: 2, failed: 1 });
  });
  test("TAP (node --test-reporter=tap and other TAP runners): the summary comes last, so `| tail` keeps it", () => {
    // Seen 2026-11-29: `npm test 2>&1 | tail -40` cut Node's spec summary, which sits mid-output on a failure.
    assert.deepEqual(testCounts("not ok 2 - b\n# tests 6\n# suites 4\n# pass 4\n# fail 2\n# cancelled 0\n"), { passed: 4, failed: 2 });
  });
  test("output with no counts: null", () => {
    assert.equal(testCounts("All checks passed!"), null);
    assert.equal(testCounts(""), null);
  });
});

describe("testCommand", () => {
  test("a runner at the start of a step", () => {
    assert.equal(testCommand("cd /repo && time node --test hooks/*.test.mjs 2>&1 | tail -8"), "node --test");
    assert.equal(testCommand("CI=1 npx vitest run src"), "vitest");
    assert.equal(testCommand("uv run pytest -q"), "pytest");
    assert.equal(testCommand("claude plugin test ."), "claude plugin test");
    assert.equal(testCommand("go test ./..."), "go test");
  });
  test("a `## Commands` row: its key", () => {
    assert.equal(testCommand("make fast", [{ key: "gate:fast", command: "make fast" }]), "gate:fast");
  });
  test("a test word inside a cat, a grep or a heredoc is not a test run", () => {
    assert.equal(testCommand("cat test.log | grep 'ℹ pass'"), null);
    assert.equal(testCommand("python3 - <<'PY'\nnode --test x\nPY"), null);
  });
});

// Decision D-20261129-29e5 (2026-11-29): a test run whose summary was cut (`| tail`, `| grep`) is recorded as not
// counted, so an older green run never stands for it; failure markers that are still in the output cap the grade.
describe("readTestRun", () => {
  test("a summary: the exact counts", () => {
    assert.deepEqual(readTestRun("ℹ pass 4\nℹ fail 2\n"), { passed: 4, failed: 2 });
  });
  test("no summary, failure markers left: not counted, failing", () => {
    // `npm test 2>&1 | tail -40` on Node's spec output keeps only the failure details.
    const cut = "✖ failing tests:\n\ntest at test/money.test.js:25:3\n✖ an uneven total keeps every cent (1.4ms)\n  AssertionError\n";
    assert.deepEqual(readTestRun(cut), { passed: null, failed: null, cut: true, failing: true });
    assert.equal(readTestRun("not ok 3 - the extra cents\n").failing, true);
    assert.equal(readTestRun("FAILED tests/test_money.py::test_split - AssertionError\n").failing, true);
    // go test -v lines are counts already (one line for each test), so a cut go run still counts what it shows.
    assert.deepEqual(readTestRun("--- FAIL: TestSplit (0.00s)\n"), { passed: 0, failed: 1 });
    assert.equal(readTestRun(" FAIL  src/money.test.ts > split\n").failing, true);
  });
  test("no summary and no failure marker: not counted, not known to fail", () => {
    assert.deepEqual(readTestRun("  at Test.run (node:internal/test_runner/test:1201:25)\n"), { passed: null, failed: null, cut: true, failing: false });
  });
  test("the header of Node's failing list alone is not a failure", () => {
    assert.equal(readTestRun("✖ failing tests:\n").failing, false);
  });
});

// Review 0.4.0, lane 2, F1: a summary with 0 failed tests won over the failure in the same output.
describe("a summary without a failed test, in a run that failed", () => {
  const runOf = (command, output, exit = null) => readTestRuns(command, output, [], "/", exit)[0];
  const isGreen = (run) => !run.failing && !(run.failed > 0) && (!run.cut || run.exit === "ok");
  const NODE_OK = "ℹ pass 3\nℹ fail 0\nℹ cancelled 0\n";

  const RED = {
    "pytest errors": ["pytest | tail -5", "ERROR tests/test_db.py::test_a - ConnectionError\n==== 3 passed, 2 errors in 0.50s ====\n", 2],
    "pytest with only errors": ["pytest | tail -5", "==== 1 error in 0.50s ====\n", 1],
    "a jest suite that does not load": ["npx jest | tail -20", "FAIL src/a.test.js\n  ● Test suite failed to run\n\nTest Suites: 1 failed, 1 passed, 2 total\nTests:       5 passed, 5 total\n", 1],
    "a vitest file that does not load": ["npx vitest run | tail", " Test Files  1 failed | 2 passed (3)\n      Tests  5 passed (5)\n", 1],
    "only vitest files that do not load": ["npx vitest run | tail", " Test Files  1 failed (1)\n      Tests  no tests\n", 1],
    "a vitest error outside a test": ["npx vitest run | tail", " Test Files  3 passed (3)\n      Tests  5 passed (5)\n     Errors  1 error\n", 1],
    "a cancelled node test": ["node --test | tail", "ℹ pass 1\nℹ fail 0\nℹ cancelled 1\n", 1],
    "a cancelled TAP test": ["node --test --test-reporter=tap | tail", "# pass 1\n# fail 0\n# cancelled 1\n", 1],
    "a bun file that does not load": ["bun test | tail", " 5 pass\n 0 fail\n 1 error\nRan 5 tests across 2 files. [2.10s]\n", 1],
    "a Go package that does not build": ["go test -v ./... | tail", "--- PASS: TestA (0.00s)\nok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n", 1],
    "a Go test binary that stops": ["go test -v . | tail", "--- PASS: TestA (0.00s)\nexit status 3\nFAIL\tx/a\t0.1s\nFAIL\n", 1],
  };
  for (const [name, [command, output, failed]] of Object.entries(RED))
    test(`${name}: red, also with exit 0`, () => {
      assert.equal(runOf(command, output).failed, failed);
      assert.equal(runOf(command, output, "ok").failed, failed);
    });

  test("the errors of one of two runs of a step do not stay after a green run", () => {
    const run = runOf("npx jest | tail; npx jest | tail", "Test Suites: 1 failed, 1 total\nTests:       5 passed, 5 total\nTest Suites: 1 passed, 1 total\nTests:       6 passed, 6 total\n");
    assert.deepEqual([run.passed, run.failed, isGreen(run)], [6, 0, true]);
  });

  const DOUBT = {
    "a pytest run that was interrupted": ["pytest | tail", "!!!!!! KeyboardInterrupt !!!!!!\n==== 3 passed in 0.1s ====\n"],
    "a failure line": ["node --test | tail", `not ok 2 - b\n${NODE_OK}`],
    "a coverage limit": ["npx jest | tail", `Jest: "global" coverage threshold for lines (80%) not met: 60%\nTest Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\n`],
    "an npm error": ["npm test | tail", `${NODE_OK}npm error code 1\n`],
    "a jest summary without its suites": ["npx jest | grep Tests:", "Tests:       5 passed, 5 total\n"],
    "a vitest summary without its files": ["npx vitest run | grep Tests", "      Tests  5 passed (5)\n"],
    "go test -v without the result of its package": ["go test -v ./... | head -2", "--- PASS: TestA (0.00s)\n"],
    "no test ran": ["node --test | tail", "ℹ pass 0\nℹ fail 0\n"],
  };
  for (const [name, [command, output]] of Object.entries(DOUBT))
    test(`${name}: not counted, so never green`, () => {
      const run = runOf(command, output);
      assert.deepEqual([run.cut, run.failing, isGreen(run)], [true, false, false]);
    });

  test("the exit code 0 of the runner itself is stronger than a line that looks like an error", () => {
    assert.equal(isGreen(runOf("node --test", `ERROR a log line of a test that passes\n${NODE_OK}`, "ok")), true);
  });

  test("a complete green summary through a pipe stays green", () => {
    assert.equal(isGreen(runOf("node --test | tail -8", NODE_OK)), true);
    assert.equal(isGreen(runOf("npx vitest run | tail", " Test Files  3 passed (3)\n      Tests  5 passed | 1 skipped (6)\n")), true);
    assert.equal(isGreen(runOf("npx jest | tail", "Test Suites: 1 skipped, 3 passed, 3 of 4 total\nTests:       5 passed, 5 total\n")), true);
    assert.equal(isGreen(runOf("go test -v ./... | tail", "--- PASS: TestA (0.00s)\nPASS\nok  \tx/a\t0.1s\n")), true);
    assert.equal(isGreen(runOf("pytest | tail", "==== 3 passed, 1 xfailed, 1 warning in 0.1s ====\n")), true);
  });

  // The refuter's narrowing: these have no summary that a reader knows, so they were never green.
  test("pytest -q and go test without -v stay as they were", () => {
    assert.deepEqual(readTestRun("3 passed, 2 errors in 0.50s\n"), { passed: null, failed: null, cut: true, failing: false });
    assert.equal(isGreen(runOf("go test ./... | tail", "ok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n")), false);
  });
});
