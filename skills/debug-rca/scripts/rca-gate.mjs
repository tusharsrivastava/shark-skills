#!/usr/bin/env node
/**
 * Checks a root cause analysis (RCA) against the completeness gate of shark:debug-rca.
 *
 * Usage:
 *   rca-gate.mjs check <rca.md> [--root <repository root>]
 *   rca-gate.mjs run <rca.md> --cmd '<test command>' [--phase before|after] [--root <repository root>]
 *
 * `check` reads the RCA only. It finds the structure problems: a symptom with no cause or test, a matrix cell with
 * no result, a banned phrase, a test that the Fix spec does not list, a listed test that is not in its file. It also
 * runs the closure checks of shark:solution-spec (spec-check.mjs) on the RCA.
 *
 * `run` also runs the tests that the Fix spec lists. The command must write a JUnit XML report to `{junit}` and
 * run the test files in `{files}`. Examples:
 *   --cmd 'pnpm vitest run {files} --reporter=junit --outputFile={junit}'
 *   --cmd '.venv/bin/python -m pytest {files} --junitxml={junit}'
 * Phase `before` (the default) expects each regression test to fail and each guard test to pass. Phase `after`
 * expects all of them to pass, and it checks only the Fix spec and the tests: the structure was checked before.
 *
 * Exit codes: 0 the gate passed; 1 the gate found problems; 2 a usage error or a failed run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkClosure, codeSpans, SEARCH, sections, table, testNames } from "../../solution-spec/scripts/spec-check.mjs";

export { codeSpans, sections, table, testNames };

export const BANNED = [
  /not tested/i,
  /cut (it |them )?for time/i,
  /inferred:? same (path|code|merge)/i,
  /same path \(inferred\)/i,
  /i read (this|it) in the code/i,
  /did not test/i,
  /open:? no test/i,
  /no test yet/i,
];
const REQUIRED_AXES = [
  { name: "Scope", pattern: /scope/i },
  { name: "Actor", pattern: /actor|access|role/i },
];
const NOT_APPLICABLE = /^\s*(not applicable|n\/a)\b/i;

const DEFAULT_PROPERTIES = ["D-ISO", "D-GUARD", "D-TWIN", "D-INPUT"];

function column(header, pattern) {
  return header.findIndex((h) => pattern.test(h));
}

/**
 * Reads the tests of one list in the Fix spec.
 *
 * @param {string} fixSpec The body of the Fix spec section.
 * @param {RegExp} label The label of the list, for example /regression tests/i.
 * @returns {{ file: string, name: string }[]} The tests, each as "`file` › `name`".
 */
export function fixSpecTests(fixSpec, label) {
  const lines = (fixSpec ?? "").split("\n");
  const start = lines.findIndex((l) => /^\s*-\s+/.test(l) && label.test(l));
  if (start < 0) return [];
  const indent = /^(\s*)/.exec(lines[start])[1].length;
  const block = [lines[start]];
  for (const line of lines.slice(start + 1)) {
    const own = /^(\s*)-\s+/.exec(line);
    if (own && own[1].length <= indent) break;
    if (/^\S/.test(line)) break;
    block.push(line);
  }
  const tests = [];
  for (const m of block.join("\n").matchAll(/`([^`]+)`\s*(?:›|>|::)\s*`([^`]+)`/g)) {
    tests.push({ file: m[1].trim(), name: m[2].trim() });
  }
  return tests;
}

/**
 * Finds a section by the start of its name.
 *
 * @param {Map<string, string>} s The sections of the RCA.
 * @param {string} prefix The start of the section name, in lower case.
 * @returns {string | undefined} The body, or undefined when the section is missing.
 */
function findSection(s, prefix) {
  const key = [...s.keys()].find((k) => k.startsWith(prefix));
  return key === undefined ? undefined : s.get(key);
}

const REQUIRED_SECTIONS = [
  ["symptomMap", "symptom map", "Symptom map"],
  ["evidence", "evidence", "Evidence"],
  ["matrix", "variant matrix", "Variant matrix"],
  ["twins", "twin", "Twins and history"],
  ["adjacent", "adjacent rules", "Adjacent rules"],
  ["fixSpec", "fix spec", "Fix spec"],
];

/** Reads the six required sections. Adds a problem for each one that is missing, in the table order. */
function requiredSections(s, problems) {
  const found = {};
  for (const [field, prefix, title] of REQUIRED_SECTIONS) {
    found[field] = findSection(s, prefix);
    if (found[field] === undefined) problems.push(`The section "## ${title}" is missing.`);
  }
  return found;
}

/** The context of one check: the problem list, and the report of a test that the Fix spec lists do not name. */
function makeContext(problems, tests) {
  const listed = new Set(tests.map((t) => t.name));
  const unlisted = (where, names) => {
    if (listed.size === 0) return;
    for (const n of names) if (!listed.has(n)) problems.push(`${where}: the test \`${n}\` is not in the Fix spec lists.`);
  };
  return { problems, unlisted };
}

function checkFixSpecLists({ problems }, fixSpec, regression, guard) {
  if (fixSpec === undefined) return;
  if (regression.length === 0) problems.push('Fix spec: "Regression tests" lists no test as `file` › `name`.');
  if (guard.length === 0) problems.push('Fix spec: "Guard tests" lists no test as `file` › `name`.');
}

const SKIPPED_CAUSE = /^(precondition|action|setup|not applicable|n\/a)\b/i;

function symptomRowProblems({ problems, unlisted }, row, cause, test) {
  const id = row[0] || "a row";
  if (SKIPPED_CAUSE.test(row[cause] ?? "")) return;
  const text = row.join(" ");
  const names = testNames(row[test]);
  if (!/not reproduced/i.test(text)) {
    if (!/\bC\d+\b/.test(row[cause] ?? "")) problems.push(`Symptom map ${id}: no cause (C1, C2, ...).`);
    if (names.length === 0 && !/precondition/i.test(text)) problems.push(`Symptom map ${id}: no failing test in backticks.`);
  }
  unlisted(`Symptom map ${id}`, names);
}

function checkSymptomMap(ctx, body) {
  const { header, rows } = table(body);
  const cause = column(header, /cause/);
  const test = column(header, /test/);
  if (rows.length === 0) ctx.problems.push("Symptom map: the table has no rows.");
  if (cause < 0 || test < 0) {
    ctx.problems.push('Symptom map: the table needs a "Cause" and a "Failing test" column.');
    return;
  }
  for (const row of rows) symptomRowProblems(ctx, row, cause, test);
}

function checkEvidence({ problems }, body) {
  if (!/\bobserved\b/i.test(body)) problems.push('Evidence: no row is labelled "observed".');
}

/** The cell of a matrix row that names its axis. */
function axisCell(row, axis) {
  return row[axis >= 0 ? axis : 0] ?? "";
}

function notApplicableProblems({ problems }, row, axis, label, cell) {
  const reason = cell.replace(NOT_APPLICABLE, "").replace(/^[\s:,.-]+/, "");
  if (reason.split(/\s+/).filter(Boolean).length < 4) {
    problems.push(`Variant matrix ${label}: "not applicable" needs a reason.`);
  }
  const special = REQUIRED_AXES.some((a) => a.pattern.test(axisCell(row, axis)));
  if (special && !SEARCH.test(cell)) {
    problems.push(`Variant matrix ${label}: "not applicable" on this axis needs the search command in backticks.`);
  }
}

function matrixRowProblems(ctx, row, axis) {
  const label = row.slice(0, 2).join(" / ");
  const results = row.slice(axis >= 0 ? axis + 2 : 1);
  const names = results.flatMap(testNames);
  if (names.length > 0) return ctx.unlisted(`Variant matrix ${label}`, names);
  const naAt = results.findIndex((c) => NOT_APPLICABLE.test(c));
  if (naAt < 0) {
    ctx.problems.push(`Variant matrix ${label}: no test name in backticks, and not "not applicable".`);
    return;
  }
  notApplicableProblems(ctx, row, axis, label, results.slice(naAt).join(" "));
}

function checkMatrix(ctx, body) {
  const { header, rows } = table(body);
  const axis = column(header, /axis/);
  if (rows.length === 0) ctx.problems.push("Variant matrix: the table has no rows.");
  for (const required of REQUIRED_AXES) {
    if (!rows.some((r) => required.pattern.test(axisCell(r, axis)))) {
      ctx.problems.push(`Variant matrix: no row for the ${required.name} axis.`);
    }
  }
  for (const row of rows) matrixRowProblems(ctx, row, axis);
}

function checkTwins({ problems }, body) {
  if (body.trim().length < 20) problems.push("Twins and history: the section is empty.");
}

function checkAdjacent({ problems, unlisted }, body) {
  const { header, rows } = table(body);
  const test = column(header, /guard|test/);
  for (const row of rows) {
    const names = testNames(row[test >= 0 ? test : row.length - 1]);
    if (names.length === 0) problems.push(`Adjacent rules "${row[0]}": no guard test in backticks.`);
    unlisted(`Adjacent rules "${row[0]}"`, names);
  }
}

/** Reports a banned phrase in the sections where an open cell is not allowed. */
function checkBanned({ problems }, s) {
  for (const [name, body] of s) {
    if (!/symptom map|variant matrix|adjacent rules|fix spec/.test(name)) continue;
    for (const line of body.split("\n")) {
      const hit = BANNED.find((b) => b.test(line));
      if (hit) problems.push(`${name}: a banned phrase (${hit.source}) marks an open cell: "${line.trim().slice(0, 120)}".`);
    }
  }
}

function checkProperties({ problems }, body) {
  const { header, rows } = table(body);
  const result = column(header, /cause|result/);
  for (const id of DEFAULT_PROPERTIES) {
    if (!rows.some((r) => (r[0] ?? "").toUpperCase() === id)) {
      problems.push(`Properties: the default property ${id} is missing (references/zones.md § 1).`);
    }
  }
  for (const row of rows) {
    const cell = row[result >= 0 ? result : row.length - 1] ?? "";
    if (!/\bC\d+\b/.test(cell) && testNames(cell).length === 0) {
      problems.push(`Properties ${row[0]}: no cause (C1, ...) and no test that shows that the property holds.`);
    }
  }
}

function checkRounds({ problems }, body) {
  const { header, rows } = table(body);
  const status = column(header, /status/);
  const round = column(header, /round/);
  for (const row of rows) {
    const st = row[status >= 0 ? status : row.length - 1] ?? "";
    if (/^\s*open\b/i.test(st) && !/step 5/i.test(st)) problems.push(`Rounds ${row[0]}: an open trigger. Start round 2 for it, or mark it "open: step 5".`);
    if (Number.parseInt(row[round >= 0 ? round : 0], 10) > 2) problems.push(`Rounds ${row[0]}: more than one extra round. The limit is round 2; then step 5.`);
  }
}

/** Reports a listed test whose file is missing, or whose file does not hold the test name. */
function checkTestFiles({ problems }, tests, root) {
  for (const t of tests) {
    const path = resolve(root, t.file);
    if (!existsSync(path)) {
      problems.push(`Fix spec: the test file ${t.file} does not exist.`);
    } else if (!readFileSync(path, "utf8").includes(t.name)) {
      problems.push(`Fix spec: the test "${t.name}" is not in ${t.file}.`);
    }
  }
}

/** Runs each section checker whose section exists. */
function runSectionChecks(ctx, steps) {
  for (const [body, checker] of steps) if (body !== undefined) checker(ctx, body);
}

/**
 * Checks the structure of an RCA.
 *
 * @param {string} text The RCA Markdown.
 * @param {{ root?: string }} options The repository root, to find the test files.
 * @returns {{ problems: string[], regression: {file: string, name: string}[], guard: {file: string, name: string}[] }}
 *   The problems, and the tests of the Fix spec.
 */
export function check(text, { root = process.cwd() } = {}) {
  const s = sections(text);
  const problems = [];
  const sec = requiredSections(s, problems);
  const regression = fixSpecTests(sec.fixSpec, /regression tests/i);
  const guard = fixSpecTests(sec.fixSpec, /guard tests/i);
  const ctx = makeContext(problems, [...regression, ...guard]);

  checkFixSpecLists(ctx, sec.fixSpec, regression, guard);
  runSectionChecks(ctx, [
    [sec.symptomMap, checkSymptomMap],
    [sec.evidence, checkEvidence],
    [sec.matrix, checkMatrix],
    [sec.twins, checkTwins],
    [sec.adjacent, checkAdjacent],
  ]);
  checkBanned(ctx, s);
  runSectionChecks(ctx, [
    [findSection(s, "properties"), checkProperties],
    [findSection(s, "rounds"), checkRounds],
  ]);

  const closure = checkClosure(text);
  problems.push(...closure.problems);
  ctx.unlisted("Solution spec", closure.tests);
  checkTestFiles(ctx, [...regression, ...guard], root);

  return { problems, regression, guard };
}

/**
 * Reads the test cases of a JUnit XML report.
 *
 * @param {string} xml The report.
 * @returns {{ name: string, outcome: "passed" | "failed" | "skipped" }[]} Each test case with its outcome.
 */
export function junitCases(xml) {
  const cases = [];
  const unescape = (v) =>
    v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = /\bname="([^"]*)"/.exec(m[1]);
    const inner = m[3] ?? "";
    const outcome = /<(failure|error)\b/.test(inner) ? "failed" : /<skipped\b/.test(inner) ? "skipped" : "passed";
    cases.push({ name: unescape(name ? name[1] : ""), outcome });
  }
  return cases;
}

/**
 * Finds the outcome of one test in a list of JUnit test cases.
 *
 * @param {{ name: string, outcome: string }[]} cases The test cases.
 * @param {string} name The test name from the RCA.
 * @returns {string} The outcome, or "missing".
 */
export function outcomeOf(cases, name) {
  const hit = cases.filter(
    (c) => c.name === name || c.name.endsWith(` > ${name}`) || c.name.endsWith(` ${name}`) || c.name.startsWith(`${name}[`),
  );
  if (hit.length === 0) return "missing";
  if (hit.some((c) => c.outcome === "failed")) return "failed";
  if (hit.every((c) => c.outcome === "skipped")) return "skipped";
  return "passed";
}

/**
 * Runs the Fix spec tests and compares each outcome with the phase.
 *
 * @param {{ regression: {file: string, name: string}[], guard: {file: string, name: string}[] }} tests The tests.
 * @param {{ cmd: string, phase: "before" | "after", root: string }} options The command template, the phase, the root.
 * @returns {{ problems: string[], lines: string[], error?: string }} The problems and one line for each test.
 */
export function runTests(tests, { cmd, phase, root }) {
  const dir = mkdtempSync(join(tmpdir(), "rca-gate-"));
  const junit = join(dir, "junit.xml");
  const files = [...new Set([...tests.regression, ...tests.guard].map((t) => t.file))];
  const quote = (v) => `'${v.replace(/'/g, `'\\''`)}'`;
  const command = cmd.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
  const result = spawnSync("/bin/sh", ["-c", command], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (!existsSync(junit)) {
    rmSync(dir, { recursive: true, force: true });
    const tail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n");
    return { problems: [], lines: [], error: `The command wrote no JUnit report (exit ${result.status}).\n${tail}` };
  }
  const cases = junitCases(readFileSync(junit, "utf8"));
  rmSync(dir, { recursive: true, force: true });
  const problems = [];
  const lines = [];
  const expect = (kind, t, want) => {
    const got = outcomeOf(cases, t.name);
    const ok = got === want;
    lines.push(`${ok ? "ok  " : "FAIL"} ${kind} ${t.file} › ${t.name}: ${got}, expected ${want}`);
    if (!ok) problems.push(`${kind} test "${t.name}" is ${got}; it must be ${want} ${phase} the fix.`);
  };
  for (const t of tests.regression) expect("regression", t, phase === "before" ? "failed" : "passed");
  for (const t of tests.guard) expect("guard", t, "passed");
  return { problems, lines };
}

const USAGE =
  "usage: rca-gate.mjs check <rca.md> [--root <dir>]\n       rca-gate.mjs run <rca.md> --cmd '<command with {files} and {junit}>' [--phase before|after] [--root <dir>]";

/** Makes the reader of `--name value` options. */
function optionReader(args) {
  return (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
  };
}

/** Returns the message of a bad mode or file argument, or undefined when both are good. */
function argumentError(mode, file) {
  if (!["check", "run"].includes(mode) || !file) return USAGE;
  if (!existsSync(file)) return `rca-gate: ${file} does not exist.`;
  return undefined;
}

/** Returns the message of a bad `run` option, or undefined when the options are good. */
function runOptionError(cmd, phase) {
  if (!cmd || !cmd.includes("{junit}") || !cmd.includes("{files}")) return "--cmd must contain {files} and {junit}.";
  if (!["before", "after"].includes(phase)) return "--phase is before or after.";
  return undefined;
}

/**
 * Runs the Fix spec tests for the `run` mode.
 *
 * @returns {{ error: string } | { problems: string[] }} The error of a usage or run failure, or all the problems.
 */
function runMode(result, opt, root) {
  const cmd = opt("cmd");
  const phase = opt("phase", "before");
  const error = runOptionError(cmd, phase);
  if (error) return { error };
  const run = runTests(result, { cmd, phase, root });
  if (run.error) return { error: run.error };
  for (const line of run.lines) console.log(line);
  const structure = phase === "after" ? result.problems.filter((p) => p.startsWith("Fix spec")) : result.problems;
  return { problems: [...structure, ...run.problems] };
}

/** Prints the verdict and the problems. Returns the exit code. */
function report(problems, verdictAfter) {
  if (problems.length === 0) {
    console.log("rca-gate: passed.");
    return 0;
  }
  const verdict = verdictAfter ? "The fix is not complete." : 'The RCA status stays "investigating".';
  console.log(`rca-gate: ${problems.length} problems. ${verdict}`);
  for (const p of problems) console.log(`- ${p}`);
  return 1;
}

function main(argv) {
  const [mode, file, ...rest] = argv;
  const opt = optionReader(rest);
  const invalid = argumentError(mode, file);
  if (invalid) {
    console.error(invalid);
    return 2;
  }
  const root = resolve(opt("root", process.cwd()));
  const result = check(readFileSync(file, "utf8"), { root });
  console.log(`rca-gate: ${result.regression.length} regression tests, ${result.guard.length} guard tests in the Fix spec.`);
  let problems = result.problems;
  if (mode === "run") {
    const outcome = runMode(result, opt, root);
    if (outcome.error) {
      console.error(`rca-gate: ${outcome.error}`);
      return 2;
    }
    problems = outcome.problems;
  }
  return report(problems, mode === "run" && opt("phase") === "after");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
