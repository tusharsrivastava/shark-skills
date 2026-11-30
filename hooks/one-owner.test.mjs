import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { globWords } from "./deny-secrets.mjs";
import { outcomes } from "../skills/code-authoring/scripts/test-baseline.mjs";
import { junitOutcomes } from "../skills/review/scripts/test-bite.mjs";
import { junitCases, mergeOutcome } from "../skills/code-health/scripts/junit.mjs";
import { withoutHeredocs } from "../skills/code-health/scripts/shell.mjs";

// The audit of 2026-11-30: rules that were written more than once. Each has one owner now; these tests hold them there.

describe("JUnit", () => {
  const xml = (...inner) => `<testsuite>${inner.map((x) => `<testcase classname="c" name="a &amp; b">${x}</testcase>`).join("")}<testcase classname="c" name="d"/></testsuite>`;
  test("a repeated case: failed wins, then passed, then skipped, in any order", () => {
    for (const [a, b, want] of [["passed", "skipped", "passed"], ["skipped", "passed", "passed"], ["failed", "passed", "failed"], ["skipped", "failed", "failed"], ["skipped", "skipped", "skipped"]]) assert.equal(mergeOutcome(a, b), want, `${a} ${b}`);
    assert.equal(mergeOutcome(undefined, "skipped"), "skipped");
  });
  test("the baseline and the review read one report the same way", () => {
    for (const report of [xml("", "<skipped/>"), xml("<failure/>", ""), xml("<skipped/>"), xml("<error/>")]) {
      const base = Object.entries(outcomes(report)).map(([k, v]) => [k.replace(" :: ", "::"), v]);
      assert.deepEqual(base, [...junitOutcomes(report)]);
    }
  });
  test("names are unescaped", () => assert.deepEqual(junitCases(xml(""))[0], { cls: "c", name: "a & b", outcome: "passed" }));
});

describe("heredocs", () => {
  test("two on one line, quoted and dashed delimiters, and the text after the end stays", () => {
    assert.equal(withoutHeredocs("cat <<A <<'B-1'\none\nA\ntwo\nB-1\nafter"), "cat <<A <<'B-1'\nafter");
    assert.equal(withoutHeredocs("cat <<-E\n\tx\n\tE\nafter"), "cat <<-E\nafter");
  });
  test("a here-string is not a heredoc: the guard still checks the lines after it", () => {
    assert.equal(withoutHeredocs("cat <<<word\nls *.x"), "cat <<<word\nls *.x");
    assert.deepEqual(globWords("cat <<<word\nls *.x"), ["*.x"]);
  });
});
