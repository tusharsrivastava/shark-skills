/**
 * Test runs, for shark:code-health: is a shell command a test run, and what pass and fail counts does its output
 * give. The hook hooks/test-results.mjs records the last run (health.mjs recordTestRun), and `health.mjs grade` adds
 * it to the grade: failing tests cap the overall grade at C (owner decision 2026-11-29). Before, the side pane read
 * the counts itself, so the pane and the CLI grade could disagree.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { withoutHeredocs } from "./shell.mjs";

const sum = (list) => list.reduce((a, b) => a + b, 0);
const count = (text, re) => (text.match(re) ?? []).length;

const numberIn = (line, re) => Number(re?.exec(line)?.[1] ?? 0);

/** One summary, also without a counted failed test: files that did not load or errors are failures too. */
const summaryOf = ({ passed, failed, broken, seen }, fields) => ({
  passed,
  failed: failed || broken,
  ...(fields.some((f) => f.required && !seen.has(f)) ? { partial: true } : {}),
});

/**
 * The summaries of a runner, read from its lines. The fields have the order of one summary, so a field that does not
 * come after the last one starts the next summary. A summary without a `required` field is partial.
 */
const summaryLines = (...fields) => (t) => {
  const found = [];
  let last = fields.length;
  for (const line of t.split("\n")) {
    const at = fields.findIndex((f) => f.line.test(line));
    if (at === -1) continue;
    if (at <= last) found.push({ passed: 0, failed: 0, broken: 0, seen: new Set() });
    const summary = found.at(-1);
    for (const key of ["passed", "failed", "broken"]) summary[key] += numberIn(line, fields[at][key]);
    summary.seen.add(fields[at]);
    last = at;
  }
  const isSummary = (s) => s.broken > 0 || [...s.seen].some((f) => f.passed || f.failed);
  return found.filter(isSummary).map((s) => summaryOf(s, fields));
};

/** A field of a summary that is one number on a line of its own. */
const field = (key, line) => ({ line, [key]: line });

/** go test -v has no summary: one line for each test, and one for each package that failed or did not build. */
function goSummary(t) {
  const passed = count(t, /^\s*--- PASS: /gm);
  const failed = count(t, /^\s*--- FAIL: /gm) || count(t, /^FAIL\t\S+/gm) || (passed > 0 ? count(t, /^FAIL$/gm) : 0);
  return passed + failed > 0 ? [{ passed, failed, ...(/^ok\s/m.test(t) ? {} : { partial: true }) }] : [];
}

/** The times that a runner prints, in milliseconds and in order: the number, then its unit when it has one. */
const times = (t, re) => (re ? [...t.matchAll(re)].map((m) => Math.round(Number(m[1]) * (m[2] === "s" ? 1000 : 1))) : []);

// One reader for each kind of summary: every summary in the output, in order, and the line with the runner's own time.
const READERS = [
  // node --test: "ℹ pass 5", "ℹ fail 0" and "ℹ cancelled 0".
  { kind: "node", read: summaryLines(field("passed", /^ℹ pass (\d+)$/), field("failed", /^ℹ fail (\d+)$/), field("broken", /^ℹ cancelled (\d+)$/)), time: /^ℹ duration_ms ([\d.]+)$/gm },
  // TAP (node --test-reporter=tap, tap, many runners): "# pass 4" and "# fail 2", last in the output.
  { kind: "node", read: summaryLines(field("passed", /^# pass (\d+)$/), field("failed", /^# fail (\d+)$/), field("broken", /^# cancelled (\d+)$/)), time: /^# duration_ms ([\d.]+)$/gm },
  // vitest: "Test Files  1 failed | 9 passed (10)", "Tests  2 failed | 118 passed (120)" and "Errors  1 error".
  {
    kind: "vitest",
    read: summaryLines(
      { line: /^\s*Test Files\s+\d+ /, broken: /(\d+) failed/, required: true },
      { line: /^\s*Tests\s+\d+ /, passed: /(\d+) passed/, failed: /(\d+) failed/ },
      { line: /^\s*(Type )?Errors\s+\d+ error/, broken: /(\d+) error/ },
    ),
    time: /^\s*Duration\s+([\d.]+)(ms|s)\b/gm,
  },
  // jest: "Test Suites: 1 failed, 9 passed, 10 total" and "Tests:       2 failed, 118 passed, 120 total".
  {
    kind: "jest",
    read: summaryLines(
      { line: /^Test Suites:\s+/, broken: /(\d+) failed/, required: true },
      { line: /^Tests:\s+/, passed: /(\d+) passed/, failed: /(\d+) failed/ },
    ),
    time: /^Time:\s+([\d.]+) ?(ms|s)\b/gm,
  },
  // pytest: "==== 3 failed, 120 passed, 1 error in 1.20s ====".
  {
    kind: "pytest",
    read: summaryLines({ line: /^=+ .*\d+ (passed|failed|errors?)\b.* in [\d.]+s/, passed: /(\d+) passed/, failed: /(\d+) failed/, broken: /(\d+) errors?\b/ }),
    time: /^=+ .*\d+ (?:passed|failed|errors?)\b.* in ([\d.]+)(s)/gm,
  },
  // bun and `claude plugin test`: " 76 pass", " 0 fail" and " 1 error" on lines of their own.
  { kind: "bun", read: summaryLines(field("passed", /^ (\d+) pass$/), field("failed", /^ (\d+) fail$/), field("broken", /^ (\d+) errors?$/)), time: /^Ran \d+ tests? across \d+ files?\. \[([\d.]+)(ms|s)\]/gm },
  { kind: "go", read: goSummary },
];

/** The summaries of one reader; each has its time when the output has one time for each summary. */
function summariesOf({ kind, read, time }, output) {
  const found = read(output).filter((c) => c.passed + c.failed > 0 || kind !== "vitest");
  const ms = times(output, time);
  return found.map((c, i) => ({ kind, ...c, ...(ms.length === found.length ? { ms: ms[i] } : {}) }));
}

/** Every summary in an output: { kind, passed, failed, ms? }, in order for each kind. */
const summariesIn = (output) => READERS.flatMap((r) => summariesOf(r, output));

function total(list) {
  const ms = list.every((x) => x.ms !== undefined) ? { ms: sum(list.map((x) => x.ms)) } : {};
  const partial = list.some((x) => x.partial) ? { partial: true } : {};
  return { passed: sum(list.map((x) => x.passed)), failed: sum(list.map((x) => x.failed)), ...partial, ...ms };
}

// The lines that mark one failed test in the common runners: Node's spec (✖, but not the header of its failing
// list), TAP (not ok), pytest's short summary (FAILED), go test -v (--- FAIL:), vitest and jest (FAIL).
const FAILURE = /^\s*(✖ (?!failing tests:)|not ok \d+|FAILED |--- FAIL: |FAIL\s)/m;

// The lines of a run that stopped or had errors: npm, make, cargo, bun and Node errors, pytest's ERROR, INTERNALERROR
// and "!!!! Interrupted" lines, a TAP bail out, a Go panic, a Python traceback, a coverage limit.
const TROUBLE = /^\s*(ERROR\b|npm (ERR!|error)|make(\[\d+\])?: \*\*\* |[Ee]rror(\[\w+\])?: |INTERNALERROR>|!{3,} |Bail out!|panic: |Traceback )|coverage threshold|coverage does not meet/m;

// Test runners, matched at the start of one command step, with the kind of their summary ("any": it depends).
const RUNNERS = [
  [/^node\b.*\s--test\b/, "node --test", "node"],
  [/^(npx\s+)?(pytest|vitest|jest|mocha)\b/, "$2", "$2"],
  [/^go\s+test\b/, "go test", "go"],
  [/^cargo\s+test\b/, "cargo test", "any"],
  [/^(npm|pnpm|yarn)(\s+run)?\s+test\b/, "$1 test", "any"],
  [/^bun\s+test\b/, "bun test", "bun"],
  [/^claude\s+plugin\s+test\b/, "claude plugin test", "bun"],
  [/^make\s+(fast|test|check)\b/, "make $1", "any"],
];
const KINDS = new Set(READERS.map((r) => r.kind));

/** A step without shell words, env assignments, runner prefixes and redirections. */
const cleanStep = (step) =>
  step
    .trim()
    .replace(/^((do|then|else|if|while|!|\{)\s+)+/, "")
    .replace(/^(time\s+)?((\w+=\S*)\s+)*/, "")
    .replace(/^((uv|poetry|pipenv|pdm|hatch)\s+run|bundle\s+exec)\s+/, "")
    .replace(/\s*\d?(>{1,2}|<)\s*&?\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The folder of a run that the command text does not tell: a variable, a command, the home folder. */
export const UNKNOWN = "?";

/** The folder after `cd target`. A folder that is already the target stays: the shell can keep an earlier `cd`. */
function folderAfter(dir, target) {
  const name = target.replace(/^["']|["']$/g, "").replace(/\/$/, "");
  if (dir === UNKNOWN || /^~|[$`]/.test(name)) return UNKNOWN;
  const next = resolve(dir, name);
  return !existsSync(next) && (dir === name || dir.endsWith(`/${name}`)) ? dir : next;
}

/** The steps of a command with the folder of each: { text, dir }. A `cd` inside parentheses ends with them. */
function stepsOf(command, cwd) {
  const quiet = withoutHeredocs(command).replace(/'[^']*'|"[^"]*"/g, (q) => (/[;&|()\n]/.test(q) ? "Q" : q));
  const out = [];
  const outer = [];
  let dir = cwd;
  for (const part of quiet.split(/(&&|\|\||;|\n|\||\(|\))/)) {
    if (part === "(") outer.push(dir);
    else if (part === ")") dir = outer.pop() ?? dir;
    const text = cleanStep(part);
    const cd = /^cd\s+(\S+)/.exec(text);
    if (cd) dir = folderAfter(dir, cd[1]);
    else if (text !== "") out.push({ text, dir });
  }
  return out;
}

// Flags that run only some of the tests; most take a value, which is not a path.
const NARROW = /\s(--test-name-pattern|--test-only|--testNamePattern|--grep|--filter|-k|-t|-g|-m|-run)(?=[\s=]|$)/;
const NARROW_VALUE = /\s(--test-name-pattern|--testNamePattern|--grep|--filter|-k|-t|-g|-m|-run)\s+('[^']*'|"[^"]*"|\S+)/g;
const EVERYTHING = new Set([".", "./", "./..."]);

/** The known runner of a step and the kind of its summary; "" and "any" without one. */
function runnerOf(text) {
  for (const [pattern, name, kind] of RUNNERS) {
    const m = pattern.exec(text);
    const fill = (t) => t.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? "");
    if (m) return { runner: fill(name), kind: KINDS.has(fill(kind)) ? fill(kind) : "any" };
  }
  return { runner: "", kind: "any" };
}

/** Whether a step is the command of a row, also with more words; a row with a placeholder stands for any value. */
const isRowOf = (text, { command, open }) => text === command || text.startsWith(open ? command : `${command} `);

/** Whether a command has every command of the row of a key: the whole row. */
const hasWholeRow = (steps, rows, key) => rows.filter((r) => r.key === key).every((r) => steps.some((s) => isRowOf(s.text, r)));

/** The test run of one step, or null: its name, the kind of its summary, what it covers, and `part`: not the whole row. */
function testOf({ text, dir }, rows, steps) {
  if (/\bverify-staged\.mjs\b/.test(text)) return null; // it runs tests on the staged part, and records them itself
  const keyed = rows.find((r) => isRowOf(text, r));
  const { runner, kind } = runnerOf(text);
  if (!keyed && !runner) return null;
  const own = runner === "node --test" ? 1 : runner.split(" ").length + (text.startsWith("npx ") ? 1 : 0);
  const args = text.replace(NARROW_VALUE, "").split(" ").slice(own).filter((w) => !w.startsWith("-") && !EVERYTHING.has(w));
  const part = keyed && !runner && !hasWholeRow(steps, rows, keyed.key) ? { part: true } : {};
  return { name: keyed?.key ?? runner, base: keyed?.command ?? runner, ...part, kind, key: `${dir}|${text}`, dir, args, narrow: NARROW.test(` ${text}`) };
}

const testsOf = (command, rows, cwd) => stepsOf(command, cwd).map((step, _, steps) => testOf(step, rows, steps)).filter(Boolean);

/**
 * The counts of each step of one kind: one summary for each step. With fewer summaries, a step that runs again and
 * again has the last one. Else all of them are added up, so no red is lost (a loop, or different steps).
 */
function countsFor(steps, summaries) {
  if (!summaries.length) return steps.map(() => null);
  const isRepeated = new Set(steps.map((s) => s.key)).size === 1;
  if (isRepeated && summaries.length < steps.length) return steps.map(() => total(summaries.slice(-1)));
  return summaries.length === steps.length ? summaries.map((x) => total([x])) : steps.map(() => total(summaries));
}

/**
 * The exit code as far as it says something about the tests ("ok", "failed" or null). In a chain of `&&` steps, "ok"
 * holds for each step, and "failed" holds for the tests only when they are one step and the last one. The exit code of
 * a pipe, a list, a group or a background command is not the test's.
 */
function exitFor(command, steps, cwd, exit) {
  const text = withoutHeredocs(command).trim().replace(/'[^']*'|"[^"]*"/g, "Q").replace(/\d?>&\d/g, "");
  if (exit === null || /[;|\n()]|(^|[^&])&([^&]|$)/.test(text)) return null;
  if (exit === "ok") return "ok";
  const isLast = stepsOf(command, cwd).at(-1);
  return steps.length === 1 && isLast && steps[0].key === `${isLast.dir}|${isLast.text}` ? "failed" : null;
}

/** The counts of a run with its exit code: a failed exit is a failing run, also when the counts are green. */
function withExit(counts, exit) {
  if (exit === "failed" && !(counts.failed > 0)) return { ...counts, exit, failing: true };
  return exit === null ? counts : { ...counts, exit };
}

/** The counts of one step, or `cut` without counts. Green counts that the output makes doubtful are `cut` too. */
function readCounts(counts, { isFailing, isTrouble, exit }) {
  if (!counts) return { passed: null, failed: null, cut: true, failing: isFailing };
  const { partial, ...plain } = counts;
  const isDoubtful = plain.failed === 0 && exit !== "ok" && (partial || isTrouble || plain.passed === 0);
  return isDoubtful ? { ...plain, cut: true, failing: false } : plain;
}

/** A step that only reads the output of the step before it. */
const isFilter = (text) => /^(tail|head|grep|tee|cat|sed|awk)\b/.test(text);

/**
 * The rows of one command of a `## Commands` row: one for each step, without its folder and its filters. `open` when a
 * placeholder continues the last word of the command, so that the row stands for any value.
 */
export function rowsOf(key, command) {
  const text = command.split(/[<{]/)[0];
  const steps = stepsOf(text, "/").map((s) => s.text).filter((t) => /\w/.test(t) && !isFilter(t));
  const isOpen = text !== command && !/\s$/.test(text);
  return steps.map((step, i) => ({ key, command: step, open: isOpen && i === steps.length - 1 }));
}

/** Whether a command does nothing but its one test run, so that its time is the time of the run. */
export const isOnlyStep = (command) => stepsOf(command, "/").filter((s) => /\w/.test(s.text) && !isFilter(s.text)).length === 1; // the steps hold the separators too

/**
 * The test runs of a command, one for each different step (the last run of a step wins): what the step is (testOf)
 * and its counts. A run whose summary was cut (`| tail`, `| grep`) is recorded too, as `cut`, so that an older green run
 * never stands for it; it is `failing` when a failure marker is still in the output (D-20261129-29e5). Green counts are
 * `cut` too when the output shows an error or a part of the summary only, and the exit code is not the test's. `exit` ("ok",
 * "failed" or null) counts as far as it belongs to the tests (exitFor).
 */
export function readTestRuns(command, output, rows = [], cwd = "/", exit = null) {
  const steps = testsOf(command, rows, cwd);
  const own = exitFor(command, steps, cwd, exit);
  const summaries = summariesIn(output);
  const direct = new Set(steps.map((s) => s.kind).filter((k) => k !== "any"));
  const isRed = summaries.some((x) => x.failed > 0);
  const isFailing = !isRed && FAILURE.test(output);
  const isTrouble = isFailing || (!isRed && TROUBLE.test(output));
  const runs = new Map();
  for (const kind of new Set(steps.map((s) => s.kind))) {
    const mine = steps.filter((s) => s.kind === kind);
    const counts = countsFor(mine, summaries.filter((x) => (kind === "any" ? !direct.has(x.kind) : x.kind === kind)));
    mine.forEach((s, i) => runs.set(s.key, { ...s, ...withExit(readCounts(counts[i], { isFailing, isTrouble, exit: own }), own) }));
  }
  return [...runs.values()];
}

const globOf = (arg) => new RegExp(`^${arg.replace(/[.+^$(){}|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}(/.*)?$`);

/** Whether a run is only a part of its row that no summary shows to be tests (D-20261201-53a2). */
export const isRowPart = (run) => run.part === true && run.passed === null;

/** Whether a run tested at least what another run tested: the same runner and folder, and all of its paths. */
export function covers(wide, small) {
  if (wide.key === small.key) return true;
  if (wide.narrow || wide.dir !== small.dir || wide.name !== small.name || wide.base !== small.base) return false;
  if (!wide.args.length) return true;
  return small.args.length > 0 && small.args.every((a) => wide.args.some((w) => w === a || globOf(w).test(a)));
}
