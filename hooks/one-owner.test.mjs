import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { globWords } from "./deny-secrets.mjs";
import { outcomes } from "../skills/code-authoring/scripts/test-baseline.mjs";
import { junitOutcomes } from "../skills/review/scripts/test-bite.mjs";
import { STARTER_RULES as doctorRules } from "../skills/init/scripts/doctor.mjs";
import { grade } from "../skills/code-health/scripts/grade.mjs";
import { DEFAULT_BUDGETS } from "../skills/code-health/scripts/health.mjs";
import { junitCases, mergeOutcome } from "../skills/code-health/scripts/junit.mjs";
import { STARTER_RULES, starterRule } from "../skills/code-health/scripts/languages.mjs";
import { isBlocking, overLimits } from "../skills/code-health/scripts/limits.mjs";
import { lizardToSarif } from "../skills/code-health/scripts/lizard2sarif.mjs";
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

describe("starter rules", () => {
  test("doctor uses the list of code-health; each file has one rule file by its language", () => {
    assert.equal(doctorRules, STARTER_RULES);
    assert.deepEqual(["a.py", "a.ts", "a.mjs", "a.go", "a.rs", "a.rb"].map(starterRule), ["sec-python.yaml", "sec-javascript.yaml", "sec-javascript.yaml", "sec-go.yaml", "sec-rust.yaml", null]);
  });
});

describe("limits", () => {
  const fn = (ccn, nloc = 1, params = 1) => ({ name: "f", file: "a.js", start: 1, ccn, nloc, params });
  test("the SARIF results and the grade count the same functions", () => {
    for (const f of [fn(10), fn(11), fn(21), fn(1, 60), fn(1, 61), fn(1, 1, 5), fn(1, 1, 6)]) {
      const over = overLimits(f, DEFAULT_BUDGETS).map((x) => x.rule);
      assert.deepEqual(lizardToSarif([f]).runs[0].results.map((r) => r.ruleId), over);
      assert.equal(grade({ functions: [f], securityFindings: [], archBreaks: 0, markers: { marked: 0, todo: 0, files: 1 } }, DEFAULT_BUDGETS).dimensions[0].score < 100, over.length > 0);
    }
    assert.deepEqual([isBlocking(fn(20), DEFAULT_BUDGETS), isBlocking(fn(21), DEFAULT_BUDGETS)], [false, true]);
  });
});

describe("security.block", () => {
  const score = (level, block) => {
    const g = grade({ functions: [], securityFindings: [{ level }], archBreaks: 0, markers: { marked: 0, todo: 0, files: 1 } }, { ...DEFAULT_BUDGETS, "security.block": block });
    return [g.overall.cappedBy ?? [], g.dimensions[2].grade];
  };
  test("the default is error: a warning caps nothing", () => {
    assert.deepEqual(score("warning", "error"), [[], "A"]);
    assert.deepEqual(score("error", "error"), [["1 security error"], "C"]);
  });
  test("warning: a warning blocks and caps too; note: every finding", () => {
    assert.deepEqual(score("warning", "warning"), [["1 blocking security finding"], "C"]);
    assert.deepEqual(score("error", "warning")[0], ["1 blocking security finding"]);
    assert.deepEqual(score("note", "note")[0], ["1 blocking security finding"]);
  });
  test("a value that is no level counts as error", () => assert.deepEqual(score("warning", "nonsense")[0], []));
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
