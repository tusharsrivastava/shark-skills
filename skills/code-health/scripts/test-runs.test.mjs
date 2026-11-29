import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { testCommand, testCounts } from "./test-runs.mjs";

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
