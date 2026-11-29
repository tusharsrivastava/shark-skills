import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_GRADE_BUDGETS, grade, gradeOf, withTests, scoreArchitecture, scoreKnownIssues, scoreOverall, scoreQuality, scoreSecurity } from "./grade.mjs";

const budgets = { "ccn.warn": 10, "ccn.block": 20, "nloc.warn": 60, "params.warn": 5, ...DEFAULT_GRADE_BUDGETS };
const fn = (ccn, nloc = 10, params = 1) => ({ ccn, nloc, params });

test("band edges: each lowest score has its grade, one below has the next", () => {
  const edges = [[97, "A+"], [96, "A"], [93, "A"], [92, "A-"], [90, "A-"], [89, "B+"], [87, "B+"], [86, "B"], [83, "B"], [82, "B-"], [80, "B-"], [79, "C+"], [77, "C+"], [76, "C"], [73, "C"], [72, "C-"], [70, "C-"], [69, "D+"], [67, "D+"], [66, "D"], [60, "D"], [59, "F"], [0, "F"]];
  for (const [score, g] of edges) assert.equal(gradeOf(score), g, `score ${score}`);
});

test("quality: the share of functions within every budget, minus 5 per blocking function", () => {
  assert.deepEqual(scoreQuality([fn(1), fn(2), fn(3), fn(4)], budgets), { score: 100, grade: "A+", reason: "4 functions in budget" });
  // 1 of 10 over ccn.warn: 90.
  assert.equal(scoreQuality([...Array(9).fill(fn(2)), fn(12)], budgets).score, 90);
  // 1 of 10 over ccn.block: 90 - 5 = 85.
  const q = scoreQuality([...Array(9).fill(fn(2)), fn(25)], budgets);
  assert.equal(q.score, 85);
  assert.equal(q.reason, "1 of 10 over budget, 1 blocking");
  // length and parameters count too.
  assert.equal(scoreQuality([fn(1, 61), fn(1, 10, 6)], budgets).score, 0);
  assert.equal(scoreQuality([], budgets), null);
});

test("security: 25 per error, 5 per warning, and any error caps the grade at C", () => {
  assert.deepEqual(scoreSecurity([], budgets), { score: 100, grade: "A+", reason: "no findings" });
  assert.equal(scoreSecurity([{ level: "warning" }, { level: "warning" }], budgets).score, 90);
  // One error alone gives 75 (C) by weight; the cap keeps it at C.
  const one = scoreSecurity([{ level: "error" }], budgets);
  assert.equal(one.grade, "C");
  assert.equal(one.reason, "1 error");
  // A lighter weight would give A-; the cap still keeps it at C.
  assert.equal(scoreSecurity([{ level: "error" }], { ...budgets, "grade.sec_error": 5 }).grade, "C");
  assert.equal(scoreSecurity(null, budgets), null);
});

test("architecture and known issues", () => {
  assert.equal(scoreArchitecture(0, budgets).grade, "A+");
  assert.equal(scoreArchitecture(2, budgets).score, 80);
  assert.equal(scoreArchitecture(null, budgets), null);
  assert.deepEqual(scoreKnownIssues(2, 3, budgets), { score: 84, grade: "B", reason: "2 queued, 3 accepted" });
  assert.equal(scoreKnownIssues(null, null, budgets), null);
});

test("overall: the mean, at most one band above the worst dimension", () => {
  // Mean 95 (A) but the worst is C: capped at C+ (top score 79).
  const capped = scoreOverall([{ score: 100, grade: "A+" }, { score: 100, grade: "A+" }, { score: 100, grade: "A+" }, { score: 75, grade: "C" }]);
  assert.deepEqual(capped, { score: 79, grade: "C+" });
  // No cap needed: the mean is already within one band of the worst.
  assert.deepEqual(scoreOverall([{ score: 95, grade: "A" }, { score: 91, grade: "A-" }]), { score: 93, grade: "A" });
  // Dimensions without data do not count.
  assert.deepEqual(scoreOverall([{ score: 100, grade: "A+" }, { score: null, grade: null }]), { score: 100, grade: "A+" });
  assert.equal(scoreOverall([{ score: null }]), null);
});

test("grade: a dimension without data names the row that adds it", () => {
  const g = grade({ functions: [fn(1)], securityFindings: [], archBreaks: null, queued: 1, accepted: 0 }, budgets);
  assert.deepEqual(g.dimensions.map((d) => [d.name, d.grade]), [["quality", "A+"], ["architecture", null], ["security", "A+"], ["known issues", "A"]]);
  assert.equal(g.dimensions[1].reason, "add the arch:check row");
  assert.equal(g.dimensions[1].missing, true);
  assert.equal(g.overall.grade, "A+");
});

test("no overall grade without quality or security data: one minor dimension does not make an A+", () => {
  const g = grade({ functions: null, securityFindings: null, archBreaks: null, queued: null, accepted: 0 }, budgets);
  assert.equal(g.overall, null);
  const onlyArch = grade({ functions: null, securityFindings: null, archBreaks: 0, queued: 2, accepted: null }, budgets);
  assert.equal(onlyArch.overall, null);
});

// Owner decision 2026-11-29: any blocker caps the overall grade at C, in the kit grade itself, so the side pane and
// the CLI read one source. Seen the same day: one arch:check break (error) left the overall grade at A.
const fns = (n, ccn = 3) => Array.from({ length: n }, () => ({ ccn, nloc: 10, params: 1 }));

test("a blocker caps the overall grade at C and names the cause", () => {
  const archBreak = grade({ functions: fns(100), securityFindings: [], archBreaks: 1 }, budgets);
  assert.equal(archBreak.overall.grade, "C");
  assert.deepEqual(archBreak.overall.cappedBy, ["1 rule break"]);

  const secError = grade({ functions: fns(100), securityFindings: [{ level: "error" }], archBreaks: 0 }, budgets);
  assert.equal(secError.overall.grade, "C");
  assert.deepEqual(secError.overall.cappedBy, ["1 security error"]);

  const overBlock = grade({ functions: [...fns(199), { ccn: 25, nloc: 10, params: 1 }], securityFindings: [] }, budgets);
  assert.equal(overBlock.overall.grade, "C");
  assert.deepEqual(overBlock.overall.cappedBy, ["1 function over ccn.block"]);
});

test("a main language that no security analyzer checks caps the overall grade at C", () => {
  const r = grade({ functions: fns(100), securityFindings: [], securityGaps: ["go"] }, budgets);
  assert.equal(r.overall.grade, "C");
  assert.deepEqual(r.overall.cappedBy, ["security not checked for go"]);
});

test("no blocker: no cap; a worse grade than C stays", () => {
  const clean = grade({ functions: fns(100), securityFindings: [{ level: "warning" }], archBreaks: 0 }, budgets);
  assert.equal(clean.overall.grade, "A+");
  assert.equal(clean.overall.cappedBy, undefined);
  const bad = grade({ functions: [...fns(10), ...fns(10, 15)], securityFindings: [], archBreaks: 3 }, budgets);
  assert.equal(bad.overall.grade, gradeOf(bad.overall.score));
  assert.ok(bad.overall.score < 73);
});

// Decision D-20261129-29e5: a cut test run caps the grade when failures are still visible, and never counts as green.
test("withTests: counted failures, a cut run with failures, a cut run without", () => {
  const ok = grade({ functions: fns(100), securityFindings: [] }, budgets);
  assert.deepEqual(withTests(ok, { command: "t", passed: 4, failed: 2, at: 1 }).overall.cappedBy, ["2 failing tests"]);
  const cutRed = withTests(ok, { command: "t", passed: null, failed: null, cut: true, failing: true, at: 1 });
  assert.equal(cutRed.overall.grade, "C");
  assert.deepEqual(cutRed.overall.cappedBy, ["failing tests (output cut)"]);
  const cutUnknown = withTests(ok, { command: "t", passed: null, failed: null, cut: true, failing: false, at: 1 });
  assert.equal(cutUnknown.overall.grade, "A+");
  assert.equal(cutUnknown.tests.cut, true);
});
