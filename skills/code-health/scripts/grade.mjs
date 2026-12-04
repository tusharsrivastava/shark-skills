/**
 * shark:code-health grades. Turns the findings of a full scan into a score (0 to 100) and a grade (A+ to F) for
 * four dimensions, and one overall grade. Pure functions: health.mjs gathers the inputs, this module only scores.
 *
 *   quality       100 x (functions within every budget) / (all functions), minus grade.block_fn for each function
 *                 over ccn.block, and 1 point for each percent of duplicate code over grade.duplicate_over
 *   architecture  100 - grade.arch_break x breaks
 *   security      100 - grade.sec_error x errors - grade.sec_warning x warnings; a finding at or above security.block
 *                 (default error) caps the grade at C
 *   known issues  100 - grade.queued x queued items - grade.accepted x accepted findings - grade.marker x issue
 *                 comments in the code (markers.mjs: FIXME, HACK, XXX, BUG; TODO is listed, not scored)
 *   overall       the mean of the dimensions with data, capped at one band above the worst dimension
 *                 (`overall.limitedBy` names each worst one when the cap lowers the grade); none without quality or
 *                 security data. Any blocker caps it at C (owner decision 2026-11-29): a security
 *                 error, an arch:check break, a function over ccn.block, or a main language that no security
 *                 analyzer checks. A check that was not performed caps it too (D-20261130-e1c0), for any dimension:
 *                 an incomplete scan never shows a good grade. `overall.cappedBy` names each one, so the side pane
 *                 shows this grade as it is; `overall.notPerformed` lists the dimensions.
 *
 * A score rounds down, so 100 means that nothing cost points. Each weight is a `## Quality budgets` key;
 * DEFAULT_GRADE_BUDGETS holds the defaults.
 */

import { isBlocking, overLimits } from "./limits.mjs";

export const DEFAULT_GRADE_BUDGETS = {
  "grade.block_fn": 5,
  "grade.duplicate_over": 3,
  "grade.sec_error": 25,
  "grade.sec_warning": 5,
  "grade.arch_break": 10,
  "grade.queued": 5,
  "grade.accepted": 2,
  "grade.marker": 2,
  "grade.max_age_min": 30,
};

/** Lowest score of each grade, best first. */
export const BANDS = [
  [97, "A+"],
  [93, "A"],
  [90, "A-"],
  [87, "B+"],
  [83, "B"],
  [80, "B-"],
  [77, "C+"],
  [73, "C"],
  [70, "C-"],
  [67, "D+"],
  [60, "D"],
  [0, "F"],
];

const SECURITY_CAP = "C"; // a repository with a security error grades at most C for security
const BLOCKER_CAP = "C"; // a repository with any blocker grades at most C overall

/** A score from 0 to 100, rounded down. The small part keeps 88.99999999999999 (100 - 1.1 x 10) at 89. */
const clamp = (n) => Math.max(0, Math.min(100, Math.floor(n + 1e-9)));
const num = (budgets, key) => Number(budgets[key] ?? DEFAULT_GRADE_BUDGETS[key]);
const bandIndex = (grade) => BANDS.findIndex(([, g]) => g === grade);

/** The grade of a score. */
export function gradeOf(score) {
  return BANDS.find(([min]) => score >= min)[1];
}

/** The highest score that still has the given grade. */
const topOf = (grade) => {
  const i = bandIndex(grade);
  return i === 0 ? 100 : BANDS[i - 1][0] - 1;
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Code quality from the functions of a full scan (Lizard): { ccn, nloc, params } each. */
export function scoreQuality(functions, budgets, duplicateRate) {
  if (!functions.length) return null;
  const outside = functions.filter((fn) => overLimits(fn, budgets).length > 0).length;
  const blocking = functions.filter((fn) => isBlocking(fn, budgets)).length;
  const score = clamp((100 * (functions.length - outside)) / functions.length - num(budgets, "grade.block_fn") * blocking - duplicatePoints(duplicateRate, budgets));
  const reason = outside === 0 ? `${plural(functions.length, "function")} in budget` : `${outside} of ${functions.length} over budget${blocking ? `, ${blocking} blocking` : ""}`;
  return { score, grade: gradeOf(score), reason: duplicateRate === undefined ? reason : `${reason}, ${duplicateText(duplicateRate)}` };
}

const duplicatePoints = (rate, budgets) => Math.max(0, Math.floor((rate ?? 0) - num(budgets, "grade.duplicate_over")));
const duplicateText = (rate) => (rate === null ? "duplication not measured" : `${Math.round(rate)}% duplicate`);

/** Architecture from the number of rule breaks that arch:check reports. */
export function scoreArchitecture(breaks, budgets) {
  if (breaks === null || breaks === undefined) return null;
  const score = clamp(100 - num(budgets, "grade.arch_break") * breaks);
  return { score, grade: gradeOf(score), reason: breaks === 0 ? "no rule breaks" : plural(breaks, "rule break") };
}

const LEVELS = ["note", "warning", "error"];

/** The level of `security.block`; a value that is no level counts as the default, error. */
const blockLevel = (budgets) => (LEVELS.includes(budgets["security.block"]) ? budgets["security.block"] : "error");

/** The security findings that block a merge: at or above `security.block`. */
const blockingFindings = (findings, budgets) => findings.filter((f) => LEVELS.indexOf(f.level) >= LEVELS.indexOf(blockLevel(budgets)));

/** Security from the security findings of a full scan: { level } each ("error", "warning", "note"). */
export function scoreSecurity(findings, budgets) {
  if (findings === null || findings === undefined) return null;
  const errors = findings.filter((f) => f.level === "error").length;
  const warnings = findings.filter((f) => f.level === "warning").length;
  let score = clamp(100 - num(budgets, "grade.sec_error") * errors - num(budgets, "grade.sec_warning") * warnings);
  if (blockingFindings(findings, budgets).length > 0) score = Math.min(score, topOf(SECURITY_CAP));
  const reason = errors + warnings === 0 ? "no findings" : [errors && plural(errors, "error"), warnings && plural(warnings, "warning")].filter(Boolean).join(", ");
  return { score, grade: gradeOf(score), reason };
}

function knownIssuesReason({ q, a, markers, hasHandoff }) {
  const scored = [q && `${q} queued`, a && `${a} accepted`, markers.marked && `${markers.marked} marked in code`].filter(Boolean);
  const notes = [markers.todo && `${markers.todo} TODO not scored`, !hasHandoff && "no handoff file"].filter(Boolean);
  return [...(scored.length ? scored : [`none in ${plural(markers.files, "file")}`]), ...notes].join(", ");
}

/**
 * Known issues from the scan of the code (markers.mjs), the handoff Queue and the findings accepted on purpose
 * (baseline allow list). Null without a scan: the check was not performed, whatever the handoff file says.
 */
export function scoreKnownIssues(queued, accepted, budgets, markers) {
  if (!markers) return null;
  const q = queued ?? 0;
  const a = accepted ?? 0;
  const points = num(budgets, "grade.queued") * q + num(budgets, "grade.accepted") * a + num(budgets, "grade.marker") * markers.marked;
  const score = clamp(100 - points);
  return { score, grade: gradeOf(score), reason: knownIssuesReason({ q, a, markers, hasHandoff: (queued ?? null) !== null }) };
}

/**
 * The overall grade: the mean of the dimensions with data, at most one band above the worst of them. `limitedBy` names
 * each worst dimension when that limit lowers the grade.
 */
export function scoreOverall(dimensions) {
  const scored = dimensions.filter((d) => d.score !== null && d.score !== undefined);
  if (!scored.length) return null;
  const mean = clamp(scored.reduce((sum, d) => sum + d.score, 0) / scored.length);
  const worst = Math.max(...scored.map((d) => bandIndex(d.grade)));
  const best = BANDS[Math.max(0, worst - 1)][1];
  if (mean <= topOf(best)) return { score: mean, grade: gradeOf(mean) };
  const limitedBy = scored.filter((d) => bandIndex(d.grade) === worst).map((d) => `${d.name} ${d.grade}`);
  return { score: topOf(best), grade: best, limitedBy };
}

/**
 * All grades from gathered inputs. A dimension without data has score null and names what adds it.
 * inputs: { functions?, securityFindings?, securityGaps?, archBreaks?, queued?, accepted?, markers?, failures? }; a
 * missing input is undefined or null. `failures` gives, for a dimension whose check failed, the reason; `absent` gives,
 * for a dimension that no command of its row checks, what to add.
 */
/** Why security has no score: the languages that no analyzer covers (languages.mjs), or no analyze:full row. */
const securityMissing = (gaps) => (gaps?.length ? `not checked for ${gaps.join(", ")}: no security analyzer in analyze:full covers it` : "add the analyze:full row");

/** The dimensions whose check did not run. A language gap in security has its own blocker. */
const notPerformedIn = (inputs) =>
  [
    ["quality", inputs.functions],
    ["architecture", inputs.archBreaks],
    ["security", inputs.securityGaps?.length ? [] : inputs.securityFindings],
    ["known issues", inputs.markers],
  ]
    .filter(([, data]) => data === null || data === undefined)
    .map(([name]) => name);

export function grade(inputs, budgets = {}) {
  const failed = inputs.failures ?? {};
  // A language that no analyzer checks says more than a command that failed.
  const reasonOf = (name, missing) => (name === "security" && inputs.securityGaps?.length ? missing : (failed[name] ?? inputs.absent?.[name] ?? missing));
  const dims = [
    ["quality", scoreQuality(inputs.functions ?? [], budgets, inputs.duplicateRate), inputs.functions ? "no functions found" : "add the analyze:full row"],
    ["architecture", scoreArchitecture(inputs.archBreaks, budgets), "add the arch:check row"],
    ["security", inputs.securityGaps?.length ? null : scoreSecurity(inputs.securityFindings, budgets), securityMissing(inputs.securityGaps)],
    ["known issues", scoreKnownIssues(inputs.queued ?? null, inputs.accepted ?? null, budgets, inputs.markers), "not a git repository"],
  ].map(([name, r, missing]) => (r ? { name, ...r } : { name, score: null, grade: null, reason: reasonOf(name, missing), missing: true }));
  // Quality and security carry the overall grade: without either, it would claim more than was measured.
  const core = dims.filter((d) => (d.name === "quality" || d.name === "security") && !d.missing);
  if (!core.length) return { overall: null, dimensions: dims };
  const notPerformed = notPerformedIn(inputs);
  const overall = capOverall(scoreOverall(dims), blockersOf(inputs, budgets));
  return { overall: notPerformed.length ? { ...overall, notPerformed } : overall, dimensions: dims };
}

function securityBlocker(findings, budgets) {
  const n = blockingFindings(findings, budgets).length;
  return n > 0 && plural(n, blockLevel(budgets) === "error" ? "security error" : "blocking security finding");
}

/** What blocks a merge in the inputs, one phrase each (grade.mjs header); none, an empty list. */
export function blockersOf(inputs, budgets = {}) {
  const overBlock = (inputs.functions ?? []).filter((fn) => isBlocking(fn, budgets)).length;
  const breaks = inputs.archBreaks ?? 0;
  const notPerformed = notPerformedIn(inputs);
  return [
    securityBlocker(inputs.securityFindings ?? [], budgets),
    breaks && plural(breaks, "rule break"),
    overBlock && `${plural(overBlock, "function")} over ccn.block`,
    inputs.securityGaps?.length && `security not checked for ${inputs.securityGaps.join(", ")}`,
    notPerformed.length && `check not performed: ${notPerformed.join(", ")}`,
  ].filter(Boolean);
}

/**
 * The grade with the last test run (health.mjs lastTestRun): `tests` for the side pane's row, and failing tests cap
 * the overall grade at C like any other blocker. Applied on each read, outside the grade cache: a test run changes no
 * file, so the cache would miss it.
 */
export function withTests(result, run) {
  if (!run) return result;
  const out = { ...result, tests: run };
  const cause = failureOf(run);
  if (cause && result.overall) {
    const cap = capOverall(result.overall, [cause]);
    const { limitedBy: _, ...overall } = result.overall; // the cap says if the limit still decides
    out.overall = { ...overall, ...cap, cappedBy: [...(overall.cappedBy ?? []), ...cap.cappedBy] };
  }
  return out;
}

/**
 * Gives the dimension name of each `limitedBy` text of an overall grade.
 *
 * @param overall - The overall grade, or null.
 * @param dimensions - The dimensions of the same grade.
 * @returns The names, in the order of `limitedBy`. A text that no dimension matches stays as it is.
 *
 * @example
 * ```js
 * limitNames({ limitedBy: ["known issues C"] }, [{ name: "known issues", grade: "C" }]); // ["known issues"]
 * ```
 */
export function limitNames(overall, dimensions) {
  return (overall?.limitedBy ?? []).map((text) => dimensions.find((d) => `${d.name} ${d.grade}` === text)?.name ?? text);
}

/** Adds `overall.limitedByNames` to a grade result whose overall grade has a limit. Other results stay as they are. */
export function withLimitNames(result) {
  if (!result?.overall?.limitedBy?.length) return result;
  return { ...result, overall: { ...result.overall, limitedByNames: limitNames(result.overall, result.dimensions ?? []) } };
}

/** Why a test run caps the grade, or null. A run whose summary was cut caps only when a failure shows (D-20261129-29e5). */
function failureOf(run) {
  if (run.failed > 0) return plural(run.failed, "failing test");
  if (!run.failing) return null;
  return run.exit === "failed" ? "failing tests (exit code)" : "failing tests (output cut)";
}

function capOverall(overall, blockers) {
  if (!overall || !blockers.length) return overall;
  const top = topOf(BLOCKER_CAP);
  const score = Math.min(overall.score, top);
  // A limit above the cap does not decide the grade.
  const limit = overall.limitedBy && overall.score <= top ? { limitedBy: overall.limitedBy } : {};
  return { score, grade: gradeOf(score), cappedBy: blockers, ...limit };
}
