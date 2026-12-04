import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_GRADE_BUDGETS, grade, gradeOf, limitNames, withLimitNames, withTests, scoreArchitecture, scoreKnownIssues, scoreOverall, scoreQuality, scoreSecurity } from "./grade.mjs";

const budgets = { "ccn.warn": 10, "ccn.block": 20, "nloc.warn": 60, "params.warn": 5, ...DEFAULT_GRADE_BUDGETS };
const fn = (ccn, nloc = 10, params = 1) => ({ ccn, nloc, params });
const SCAN = { marked: 0, todo: 0, files: 9 }; // a known-issues scan that found nothing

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
  const scan = (marked, todo = 0) => ({ marked, todo, files: 9 });
  assert.deepEqual(scoreKnownIssues(2, 3, budgets, scan(0)), { score: 84, grade: "B", reason: "2 queued, 3 accepted" });
  // D-20261130-fe1a: FIXME, HACK, XXX and BUG cost 2 points each; TODO is listed and costs nothing.
  assert.deepEqual(scoreKnownIssues(null, null, budgets, scan(4, 7)), { score: 92, grade: "A-", reason: "4 marked in code, 7 TODO not scored, no handoff file" });
  assert.deepEqual(scoreKnownIssues(null, 0, budgets, scan(0)), { score: 100, grade: "A+", reason: "none in 9 files, no handoff file" });
  assert.equal(scoreKnownIssues(2, 0, budgets, null), null, "no scan: not performed, whatever the handoff file says");
});

test("overall: the mean, at most one band above the worst dimension", () => {
  // Mean 95 (A) but the worst is C: capped at C+ (top score 79).
  const high = ["quality", "architecture", "security"].map((name) => ({ name, score: 100, grade: "A+" }));
  const capped = scoreOverall([...high, { name: "known issues", score: 75, grade: "C" }]);
  assert.deepEqual(capped, { score: 79, grade: "C+", limitedBy: ["known issues C"] });
  // No cap needed: the mean is already within one band of the worst.
  assert.deepEqual(scoreOverall([{ score: 95, grade: "A" }, { score: 91, grade: "A-" }]), { score: 93, grade: "A" });
  // Dimensions without data do not count.
  assert.deepEqual(scoreOverall([{ score: 100, grade: "A+" }, { score: null, grade: null }]), { score: 100, grade: "A+" });
  assert.equal(scoreOverall([{ score: null }]), null);
});

test("limitNames: the dimension names of limitedBy; a text that no dimension matches stays as it is", () => {
  const dimensions = [{ name: "architecture", grade: "C-" }, { name: "known issues", grade: "C-" }];
  assert.deepEqual(limitNames({ limitedBy: ["architecture C-", "known issues C-"] }, dimensions), ["architecture", "known issues"]);
  assert.deepEqual(limitNames({ limitedBy: ["old name D"] }, dimensions), ["old name D"]);
  assert.deepEqual(limitNames({ limitedBy: undefined }, dimensions), []);
  assert.deepEqual(limitNames(null, dimensions), []);
});

test("withLimitNames: overall.limitedByNames beside limitedBy; no field when nothing limits the grade", () => {
  const high = ["quality", "architecture", "security"].map((name) => ({ name, score: 100, grade: "A+" }));
  const dimensions = [...high, { name: "known issues", score: 75, grade: "C" }];
  const limited = withLimitNames({ overall: scoreOverall(dimensions), dimensions });
  assert.deepEqual([limited.overall.limitedBy, limited.overall.limitedByNames], [["known issues C"], ["known issues"]]);
  const free = { overall: { score: 95, grade: "A" }, dimensions: high };
  assert.deepEqual(withLimitNames(free), free);
  assert.deepEqual(withLimitNames({ overall: null, dimensions: [] }), { overall: null, dimensions: [] });
});

// Owner request 2026-11-30: the pane showed C with three dimensions at 100 and no reason.
test("overall: every dimension at the limit is named; a blocker cap that is lower takes the place of the limit", () => {
  const two = scoreOverall([{ name: "quality", score: 100, grade: "A+" }, { name: "security", score: 100, grade: "A+" }, { name: "architecture", score: 70, grade: "C-" }, { name: "known issues", score: 71, grade: "C-" }]);
  assert.deepEqual(two, { score: 76, grade: "C", limitedBy: ["architecture C-", "known issues C-"] });
  const inputs = { functions: [fn(1)], securityFindings: [], archBreaks: 0, accepted: 0, markers: SCAN };
  assert.deepEqual(grade({ ...inputs, queued: 6 }, budgets).overall, { score: 76, grade: "C", limitedBy: ["known issues C-"] });
  // Both hold the grade at C: both are named.
  const both = withTests(grade({ ...inputs, queued: 6 }, budgets), { failed: 1 }).overall;
  assert.deepEqual([both.grade, both.cappedBy, both.limitedBy], ["C", ["1 failing test"], ["known issues C-"]]);
  // The limit alone gives B-, the failing test gives C: the limit does not decide.
  const blocked = withTests(grade({ ...inputs, queued: 4 }, budgets), { failed: 1 }).overall;
  assert.deepEqual([blocked.grade, blocked.limitedBy], ["C", undefined]);
});

// Owner request 2026-11-30: quality showed 100% with 13 of 2,664 functions over budget.
test("a score rounds down: 100 only when nothing costs points", () => {
  const q = scoreQuality([...Array(2651).fill(fn(2)), ...Array(13).fill(fn(12))], budgets);
  assert.equal(q.score, 99);
  assert.equal(scoreSecurity([{ level: "warning" }], { ...budgets, "grade.sec_warning": 0.1 }).score, 99);
  assert.equal(scoreOverall([{ name: "a", score: 100, grade: "A+" }, { name: "b", score: 99, grade: "A+" }]).score, 99);
  // 100 - 1.1 x 10 is 89, also when the machine computes 88.99999999999999.
  assert.equal(scoreArchitecture(10, { ...budgets, "grade.arch_break": 1.1 }).score, 89);
});

test("grade: a dimension without data names the row that adds it", () => {
  const g = grade({ functions: [fn(1)], securityFindings: [], archBreaks: null, queued: 1, accepted: 0, markers: SCAN }, budgets);
  assert.deepEqual(g.dimensions.map((d) => [d.name, d.grade]), [["quality", "A+"], ["architecture", null], ["security", "A+"], ["known issues", "A"]]);
  assert.equal(g.dimensions[1].reason, "add the arch:check row");
  assert.equal(g.dimensions[1].missing, true);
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
  const archBreak = grade({ functions: fns(100), securityFindings: [], archBreaks: 1, markers: SCAN }, budgets);
  assert.equal(archBreak.overall.grade, "C");
  assert.deepEqual(archBreak.overall.cappedBy, ["1 rule break"]);

  const secError = grade({ functions: fns(100), securityFindings: [{ level: "error" }], archBreaks: 0, markers: SCAN }, budgets);
  assert.equal(secError.overall.grade, "C");
  assert.deepEqual(secError.overall.cappedBy, ["1 security error"]);

  const overBlock = grade({ functions: [...fns(199), { ccn: 25, nloc: 10, params: 1 }], securityFindings: [], archBreaks: 0, markers: SCAN }, budgets);
  assert.equal(overBlock.overall.grade, "C");
  assert.deepEqual(overBlock.overall.cappedBy, ["1 function over ccn.block"]);
});

test("a main language that no security analyzer checks caps the overall grade at C", () => {
  const r = grade({ functions: fns(100), securityFindings: [], securityGaps: ["go"], archBreaks: 0, markers: SCAN }, budgets);
  assert.equal(r.overall.grade, "C");
  assert.deepEqual(r.overall.cappedBy, ["security not checked for go"]);
});

test("no blocker: no cap; a worse grade than C stays", () => {
  const clean = grade({ functions: fns(100), securityFindings: [{ level: "warning" }], archBreaks: 0, markers: SCAN }, budgets);
  assert.equal(clean.overall.grade, "A+");
  assert.equal(clean.overall.cappedBy, undefined);
  const bad = grade({ functions: [...fns(10), ...fns(10, 15)], securityFindings: [], archBreaks: 3 }, budgets);
  assert.equal(bad.overall.grade, gradeOf(bad.overall.score));
  assert.ok(bad.overall.score < 73);
});

// Decision D-20261129-29e5: a cut test run caps the grade when failures are still visible, and never counts as green.
test("withTests: counted failures, a cut run with failures, a cut run without", () => {
  const ok = grade({ functions: fns(100), securityFindings: [], archBreaks: 0, markers: SCAN }, budgets);
  assert.deepEqual(withTests(ok, { command: "t", passed: 4, failed: 2, at: 1 }).overall.cappedBy, ["2 failing tests"]);
  const cutRed = withTests(ok, { command: "t", passed: null, failed: null, cut: true, failing: true, at: 1 });
  assert.equal(cutRed.overall.grade, "C");
  assert.deepEqual(cutRed.overall.cappedBy, ["failing tests (output cut)"]);
  const cutUnknown = withTests(ok, { command: "t", passed: null, failed: null, cut: true, failing: false, at: 1 });
  assert.equal(cutUnknown.overall.grade, "A+");
  assert.equal(cutUnknown.tests.cut, true);
});

// Owner decision D-20261130-e1c0: a check that did not run never hides behind a good grade. Seen 2026-11-30: A+ while
// known issues was not graded at all.
test("a check that was not performed caps the overall grade at C and is named", () => {
  const all = { functions: fns(100), securityFindings: [], archBreaks: 0, markers: SCAN };
  assert.equal(grade(all, budgets).overall.grade, "A+");
  for (const [key, name] of [["functions", "quality"], ["archBreaks", "architecture"], ["securityFindings", "security"], ["markers", "known issues"]]) {
    const g = grade({ ...all, [key]: null }, budgets).overall;
    assert.equal(g.grade, "C", name);
    assert.deepEqual(g.cappedBy, [`check not performed: ${name}`]);
    assert.deepEqual(g.notPerformed, [name]);
  }
  const two = grade({ ...all, archBreaks: null, markers: null }, budgets).overall;
  assert.deepEqual(two.cappedBy, ["check not performed: architecture, known issues"]);
});

test("a scan that ran and found no functions is performed: no cap", () => {
  const g = grade({ functions: [], securityFindings: [], archBreaks: 0, markers: SCAN }, budgets);
  assert.equal(g.dimensions[0].grade, null);
  assert.equal(g.dimensions[0].reason, "no functions found");
  assert.equal(g.overall.grade, "A+");
});

test("a failed check names its failure, not a missing row", () => {
  const g = grade({ functions: null, securityFindings: [], archBreaks: 0, markers: SCAN, failures: { quality: "`lizard` not installed" } }, budgets);
  assert.equal(g.dimensions[0].reason, "`lizard` not installed");
});

// Seen 2026-11-30 in a clean checkout: a failed Lizard run hid that no analyzer checks the main language.
test("a language gap in security is named, also when a command failed", () => {
  const g = grade({ functions: null, securityFindings: null, securityGaps: ["go"], archBreaks: 0, markers: SCAN, failures: { quality: "x", security: "x" } }, budgets);
  assert.match(g.dimensions[2].reason, /not checked for go/);
  assert.equal(g.dimensions[0].reason, "x");
});

// D-20261130-f0c4: Lizard's duplicate rate counts in quality: 1 point for each percent over 3. Not measured: no points,
// no cap, and the reason says so.
test("duplication counts in quality", () => {
  const q = (duplicateRate) => grade({ functions: fns(100), securityFindings: [], archBreaks: 0, markers: SCAN, duplicateRate }, budgets);
  assert.deepEqual([q(3).dimensions[0].score, q(3.4).dimensions[0].score, q(8).dimensions[0].score], [100, 100, 95]);
  assert.match(q(8).dimensions[0].reason, /100 functions in budget, 8% duplicate/);
  assert.match(q(null).dimensions[0].reason, /duplication not measured/);
  assert.equal(q(null).overall.grade, "A+");
  assert.equal(grade({ functions: fns(100), securityFindings: [], archBreaks: 0, markers: SCAN, duplicateRate: 8 }, { ...budgets, "grade.duplicate_over": 8 }).dimensions[0].score, 100);
});
