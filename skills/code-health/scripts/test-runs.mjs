/**
 * Test runs, for shark:code-health: is a shell command a test run, and what pass and fail counts does its output
 * give. The hook hooks/test-results.mjs records the last run (health.mjs recordTestRun), and `health.mjs grade` adds
 * it to the grade: failing tests cap the overall grade at C (owner decision 2026-11-29). Before, the side pane read
 * the counts itself, so the pane and the CLI grade could disagree.
 */

import { stepsOf, withoutHeredocs } from "./shell.mjs";
import { isTestRun } from "./test-record.mjs";

export { covers } from "./test-record.mjs";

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
const field = (key, line) => ({ line, [key]: line, required: key !== "broken" });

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
      { line: /^\s*Tests\s+\d+ /, passed: /(\d+) passed/, failed: /(\d+) failed/, required: true },
      { line: /^\s*(Type )?Errors\s+\d+ error/, broken: /(\d+) error/ },
    ),
    time: /^\s*Duration\s+([\d.]+)(ms|s)\b/gm,
  },
  // jest: "Test Suites: 1 failed, 9 passed, 10 total" and "Tests:       2 failed, 118 passed, 120 total".
  {
    kind: "jest",
    read: summaryLines(
      { line: /^Test Suites:\s+/, broken: /(\d+) failed/, required: true },
      { line: /^Tests:\s+/, passed: /(\d+) passed/, failed: /(\d+) failed/, required: true },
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
// list), TAP (not ok), pytest's short summary (FAILED), go test -v (--- FAIL:), vitest and jest (FAIL), cargo's
// "test result: FAILED" and mocha's "1 failing".
export const FAILURE = /^\s*(✖ (?!failing tests:)|not ok \d+|FAILED |--- FAIL: |FAIL\s|test result: FAILED\.|0*[1-9]\d* failing[ \t]*$)/m;

/** The output lines of a run that stopped or had errors. */
const TROUBLE = /^\s*(ERROR\b|npm (ERR!|error)|make(\[\d+\])?: \*\*\* |[Ee]rror(\[\w+\])?: |INTERNALERROR>|!{3,} |Bail out!|panic: |Traceback )|coverage threshold|coverage does not meet/m;

// Test runners, matched at the start of one command step, with the kind of their summary ("any": it depends).
const RUNNERS = [
  [/^node\b(?=.*\s--test\b)/, "node --test", "node"],
  [/^(npx\s+)?vitest(\s+run)?(?=\s|$)/, "vitest", "vitest"],
  [/^(npx\s+)?(pytest|jest|mocha)(?=\s|$)/, "$2", "$2"],
  [/^go\s+test\b/, "go test", "go"],
  [/^cargo\s+test\b/, "cargo test", "any"],
  [/^(npm|pnpm|yarn)(\s+run)?\s+(test([:.-]\S*)?)(?=\s|$)/, "$1 $3", "any"],
  [/^bun\s+test\b/, "bun test", "bun"],
  [/^claude\s+plugin\s+test\b/, "claude plugin test", "bun"],
  [/^make\s+((?:fast|test|check)(?:[:.-]\S*)?)(?=\s|$)/, "make $1", "any"],
];
const KINDS = new Set(READERS.map((r) => r.kind));

/** The words of a step without the prefix of an environment tool. */
function ownWords(words) {
  const isPrefix = /^((uv|poetry|pipenv|pdm|hatch) run|bundle exec)$/.test(`${words[0]} ${words[1]}`);
  return isPrefix ? words.slice(2) : words;
}

/** The steps of a command that are no change of folder, each with its own words. */
const commandSteps = (command, cwd) => stepsOf(command, cwd).filter((s) => s.words[0] !== "cd").map((s) => ({ ...s, words: ownWords(s.words) }));

/** The words as one text, in which a space is only between two words. */
const textOf = (words) => words.map((w) => (w ?? "$").replace(/\s/g, "_")).join(" ");

// Flags that run only some of the tests; each but the first one takes a value, which is not a path.
const NARROW_FLAGS = "--test-name-pattern|--testNamePattern|--testPathPatterns?|--grep|--filter|--ignore|--deselect|-k|-t|-g|-m|-run";
const NARROW = new RegExp(`^(--test-only|${NARROW_FLAGS})(=|$)`);
const TAKES_VALUE = new RegExp(`^(${NARROW_FLAGS})$`);

/** Flags that print a text and run nothing. */
const PRINTS = /^(--help|-h|--version|-V)$/;

/** For each tool, the flags that run no test (`idle`) and those that change only the output or the speed (`harmless`). */
const TOOLS = {
  node: { idle: /^-v$/, harmless: /^(--test|--test-reporter(-destination)?|--test-(concurrency|timeout)|--experimental-test-coverage|--test-coverage-\w+|--enable-source-maps|--no-warnings|--experimental-strip-types)$/ },
  pytest: { idle: /^(--collect-only|--co|--fixtures|--markers|--setup-plan|--cache-show)$/, harmless: /^(-q+|-v+|-s|-l|-x|-r\w+|-n\d*|--(quiet|verbose|exitfirst|maxfail|tb|color|no-header|durations|cov(-report)?|no-cov|junit-?xml|strict-markers|dist))$/ },
  vitest: { idle: /^-v$/, harmless: /^--(run|coverage|silent|reporter|color|no-color|bail)$/ },
  jest: { idle: /^(-v|--(listTests|showConfig|clearCache|init))$/, harmless: /^(-i|-w\d*|--(ci|verbose|silent|coverage|colors?|no-colors?|runInBand|maxWorkers|reporters|bail|detectOpenHandles|no-cache))$/ },
  mocha: { idle: /^--(list-files|list-reporters|list-interfaces|dry-run)$/, harmless: /^(-b|-R|--(reporter|bail|exit|color|no-color))$/ },
  go: { idle: /^-(c|list|n)$/, harmless: /^-(v|race|count=[1-9]\d*|cover|coverprofile|covermode|timeout|failfast|json|parallel|p|shuffle)$/ },
  cargo: { idle: /^--(no-run|list)$/, harmless: /^(-q|-v+|--(workspace|all|quiet|verbose|locked|offline|no-fail-fast|color|nocapture|test-threads))$/ },
  bun: { harmless: /^--(coverage|bail|timeout)$/ },
  npm: { idle: /^-v$/, harmless: /^(-s|--silent)$/ },
  pnpm: { harmless: /^(-s|--silent)$/ },
  yarn: { harmless: /^--silent$/ },
  make: { idle: /^(-n|-q|-t|--(dry-run|just-print|recon|question|touch))$/, harmless: /^(-s|-j\d*|--(silent|quiet|jobs))$/ },
};

const isFlag = (word) => /^-/.test(word) && word !== "--";

/** The words without the values of the flags that run some of the tests; null for a word that the shell fills in. */
const withoutValues = (words) => words.filter((_, i) => !TAKES_VALUE.test(words[i - 1]));

/**
 * What the flags of a step say: `prints` a text only, `idle` (no test runs), `narrow` (some tests), `unknown`. `more` is
 * the words after the command of a row: the row itself says what it runs.
 */
function flagsOf(runner, words, more) {
  const tool = runner.split(" ")[0];
  const { idle, harmless } = TOOLS[tool] ?? {};
  const flags = withoutValues(more).filter(isFlag);
  const end = tool === "npm" ? words.indexOf("--") : -1;
  const own = withoutValues(end === -1 ? words : words.slice(0, end));
  const isKind = (re, flag) => re !== undefined && (re.test(flag) || re.test(flag.replace(/=.*$/, "")));
  return {
    prints: flags.some((f) => PRINTS.test(f)),
    idle: own.filter(isFlag).some((f) => isKind(idle, f)) || /^(npx )?vitest list\b/.test(textOf(words)),
    narrow: flags.some((f) => NARROW.test(f)),
    unknown: flags.some((f) => !isKind(harmless, f) && !isKind(idle, f) && !NARROW.test(f)),
  };
}

/** The words that are no flags, without the ones that mean everything; null for a word that the shell fills in. */
const pathsIn = (words) =>
  withoutValues(words)
    .filter((w) => w === null || !(w === "" || w.startsWith("-") || /^\.(\/|\/\.\.\.)?$/.test(w)))
    .map((w) => w?.replace(/(?<=.)\/$/, "") ?? null);

/** The paths of a step. No path means everything; for go it means the package of the folder. */
function pathsOf(runner, words) {
  const isEverything = runner !== "go test" || words.some((w) => w === "./...");
  const paths = pathsIn(words);
  return isEverything || paths.length ? paths : ["."];
}

/** The known runner of a step, the kind of its summary and the count of the words of its call; "" and "any" without one. */
function runnerOf(text) {
  for (const [pattern, name, kind] of RUNNERS) {
    const m = pattern.exec(text);
    const fill = (t) => t.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? "");
    if (m) return { runner: fill(name), kind: KINDS.has(fill(kind)) ? fill(kind) : "any", size: m[0].split(" ").length };
  }
  return { runner: "", kind: "any", size: 0 };
}

/** The rows with the words of each, as the one step reader gives them. */
const readRows = (rows) =>
  rows.map((row) => {
    const step = stepsOf(row.command, "/").findLast((s) => s.raw === row.command);
    return { ...row, words: ownWords(step?.words ?? []), env: step?.env ?? {} };
  });

/**
 * Whether a step is the command of a row, also with more words. A row with a placeholder stands for any value. A word
 * that the shell fills in is the same only in the same text. The words after the program of a closed row can come in any
 * order, as the paths of `node --test a b` and `node --test b a` do.
 */
function isRowOf({ words, raw }, row) {
  const isFilled = (w, i) => words[i] === null && (w === null || isValueAt(row, i)) && raw.includes(row.command);
  const isSame = (w, i) => (words[i] === w && w !== null) || isFilled(w, i) || (isValueAt(row, i) && words[i]?.startsWith(w));
  return row.words.length > 0 && (row.words.every(isSame) || isReorderedRow(words, row));
}

/** Whether the first words of a step are the words of a closed row in another order. */
function isReorderedRow(words, row) {
  const own = words.slice(0, row.words.length);
  const sorted = (list) => list.slice(1).sort().join("\u0000");
  return !row.open && own[0] === row.words[0] && [...own, ...row.words].every((w) => w !== null) && sorted(own) === sorted(row.words);
}

/**
 * The row of a step: the row with most words that the step is the command of. A closed row wins over a row with a
 * placeholder, and then the first row wins.
 */
function rowOf(step, rows) {
  const isBetter = (row, best) => !best || row.words.length > best.words.length || (row.words.length === best.words.length && best.open && !row.open);
  return rows.filter((row) => isRowOf(step, row)).reduce((best, row) => (isBetter(row, best) ? row : best), undefined);
}

const isValueAt = (row, i) => row.open === true && i === row.words.length - 1;

/** The words after the command of a row; for a row with a placeholder its value comes first. */
function wordsAfter(words, row) {
  const more = words.slice(row.words.length);
  return row.open ? [words[row.words.length - 1]?.slice(row.words.at(-1).length) ?? null, ...more] : more;
}

/** Whether a command has every command of the row of a key. One step of a row with more steps is not the whole row (D-20261203-2bf2). */
const isWholeRow = (steps, rows, key) => rows.filter((r) => r.key === key).every((r) => steps.some((s) => isCommandOf(s, r, rows)));

/** Whether a step is the command of a row, and no longer row is its row (the same command can be in two rows). */
const isCommandOf = (step, row, rows) => isRowOf(step, row) && rowOf(step, rows).words.length === row.words.length;

/** Whether a runner is known to run tests; a name with a suffix, such as `make check-format`, is not (D-20261201-4efe). */
const isSureRunner = (runner) => runner !== "" && !/^(npm|pnpm|yarn|make) \w+[:.-]/.test(runner);

/** Whether a step that is no runner stands for its row: the command has the whole row, and no step of the row is a runner (the runner stands for its tests alone). */
const isRowStep = (steps, rows, key) => isWholeRow(steps, rows, key) && !rows.some((r) => r.key === key && isSureRunner(runnerOf(textOf(r.words)).runner));

/** The name of a run, and the command it starts with: the one of its row, else its runner. `part`: not the whole row. */
function nameOf(row, runner, { steps, rows }) {
  if (!row) return { name: runner, base: runner, ...(isSureRunner(runner) ? {} : { part: true }) };
  return { name: row.key, base: row.command, ...(isSureRunner(runner) || isRowStep(steps, rows, row.key) ? {} : { part: true }) };
}

const isGate = (row) => row.key.startsWith("gate:");

// Assignments that change no choice of tests.
const HARMLESS_ENV = new Set(["CI", "NODE_ENV", "FORCE_COLOR", "TZ", "LANG", "LC_ALL"]);

/** Whether a step sets a variable that can choose the tests and that its row does not set. */
const hasUnknownEnv = (env, rowEnv = {}) => Object.entries(env).some(([name, value]) => !HARMLESS_ENV.has(name) && rowEnv[name] !== value);

/**
 * How much of the tests a run covers: "whole" (a step of a row as it is, or a bare runner in a project without a gate
 * row), "part", or "unknown". `paths` is the paths after the row or the runner; `canBeWhole` is false for a run that is never whole.
 */
function scopeOf({ narrow, idle }, unknown, paths, canBeWhole) {
  if (unknown) return "unknown";
  return canBeWhole && !narrow && !idle && !paths.length ? "whole" : "part";
}

/** Whether a step sets what its row sets (a row with a placeholder has no whole run), or is a runner in a project without a gate row. */
function canBeWhole(step, row, runner, { rows, steps }) {
  if (row) return !row.open && !hasUnknownEnv(row.env, step.env) && isWholeRow(steps, rows, row.key);
  return isSureRunner(runner) && !rows.some(isGate);
}

/** Whether a step is a call of the gate runner (`health.mjs gate <key>`). */
export const isGateRunner = (raw) => /\bhealth\.mjs["']?\s+gate\b/.test(raw);

/** The test run of one step, or null: its name (nameOf), the kind of its summary, and what it covers. */
function testOf(step, rows, steps) {
  const { words, raw, dir } = step;
  if (/\bverify-staged\.mjs\b/.test(raw) || isGateRunner(raw)) return null; // these record their own runs
  const row = rowOf(step, rows);
  const { runner, kind, size } = runnerOf(textOf(words));
  if (!row && !runner) return null;
  const more = row ? wordsAfter(words, row) : words.slice(size);
  const { prints, ...flags } = flagsOf(runner, words, more);
  if (prints) return null;
  const unknown = flags.unknown || hasUnknownEnv(step.env, row?.env);
  const name = nameOf(row, runner, { steps, rows });
  const args = pathsOf(runner, isRunnerCall(runner, row) ? words.slice(size) : more);
  const paths = row ? pathsIn(more) : args;
  const scope = scopeOf(flags, unknown, paths, canBeWhole(step, row, runner, { rows, steps }));
  return { ...name, kind, key: `${dir}|${raw}`, dir, args, ...flags, unknown, scope, ...rowSteps(row, rows) };
}

/** The commands of the steps of a row with more than one step (`of`), so that green runs of all of them make the row whole. */
function rowSteps(row, rows) {
  const of = row ? rows.filter((r) => r.key === row.key).map((r) => r.command) : [];
  return of.length > 1 ? { of } : {};
}

/** Whether the paths of a step come after the call of its runner, and not after the command of its row. */
const isRunnerCall = (runner, row) => runner !== "" && !row?.open;

/** An output without its colour and cursor codes (ANSI escape sequences), which are no text of a test. */
const withoutColour = (output) => output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");

const IS_SCRIPT_RUNNER = /^(npm|pnpm|yarn|make)\b/;

/**
 * A step that runs in a folder below the folder of the command, with that folder as part of its paths: `cd sub && runner .`
 * tests `sub`, and `cd sub && runner` tests `sub` alone, not the whole project.
 */
function inFolder(step, cwd) {
  const below = step.dir !== null && step.dir !== cwd && step.dir.startsWith(`${cwd.replace(/\/$/, "")}/`);
  const { size } = runnerOf(textOf(step.words));
  if (!below || !size || IS_SCRIPT_RUNNER.test(textOf(step.words))) return step;
  const folder = step.dir.slice(cwd.replace(/\/$/, "").length + 1);
  const [call, args] = [step.words.slice(0, size), step.words.slice(size)];
  const isPath = (w, i) => w !== null && !w.startsWith("-") && !TAKES_VALUE.test(args[i - 1]);
  const named = args.some(isPath);
  const own = args.map((w, i) => (isPath(w, i) ? (w === "." ? folder : `${folder}/${w}`) : w));
  return { ...step, words: [...call, ...own, ...(named ? [] : [folder])] };
}

/** The steps of a command, and the test run of each step that is one. The steps of `context` take part in the row checks only. */
function testsOf(command, rows, cwd, context) {
  const steps = commandSteps(command, cwd).map((step) => inFolder(step, cwd));
  const others = context.flatMap((c) => commandSteps(c.command, c.dir).map((step) => inFolder(step, c.dir)));
  const known = readRows(rows);
  const lastGate = steps.findLastIndex((step) => isGateRunner(step.raw));
  const found = steps.map((step, i) => (i < lastGate ? null : testOf(step, known, [...steps, ...others])));
  return { steps, tests: found.filter(Boolean), isLast: found.at(-1) !== null };
}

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

/** The text of a command around its steps, or null when the text of a step is not in it as one part. */
function textAround(command, steps) {
  const spaced = (text) => text.replace(/[ \t]+/g, " ");
  let rest = spaced(withoutHeredocs(command).trim());
  let around = "";
  for (const { raw } of steps) {
    const at = rest.indexOf(spaced(raw));
    if (at === -1) return null;
    around += rest.slice(0, at);
    rest = rest.slice(at + spaced(raw).length);
  }
  return (around + rest).replace(/\d?>&\d/g, "");
}

/**
 * The exit code as far as it says something about the tests ("ok", "failed" or null). In a chain of `&&` steps, "ok"
 * holds for each step, and "failed" holds for the tests only when they are one step and the last one. The exit code of
 * a pipe, a list, a group, a negation or a background command is not the test's.
 */
function exitFor(command, { tests, isLast }, cwd, exit) {
  const text = textAround(command, stepsOf(command, cwd));
  if (exit === null || text === null || /[;|\n()!]|(^|[^&])&([^&]|$)/.test(text)) return null;
  if (exit === "ok") return "ok";
  return tests.length === 1 && isLast ? "failed" : null;
}

/**
 * The counts of a run with its exit code: a failed exit is a failing run, also when the counts are green. `exitOnly`: the
 * exit code is the only sign of the failure (D-20261201-afc1). `isShown`: the output shows a failure of any runner.
 */
function withExit(counts, exit, isShown) {
  if (exit !== "failed" || counts.failed > 0) return exit === null ? counts : { ...counts, exit };
  const isExitOnly = counts.passed === null && !counts.failing && !isShown;
  return { ...counts, exit, failing: true, ...(isExitOnly ? { exitOnly: true } : {}) };
}

/** The counts of one step, or `cut` without counts. Green counts that the output makes doubtful are `cut` too. */
function readCounts(counts, { isFailing, isTrouble, exit }) {
  if (!counts) return { passed: null, failed: null, cut: true, failing: isFailing };
  const { partial, ...plain } = counts;
  const isDoubtful = plain.failed === 0 && exit !== "ok" && (partial || isTrouble || plain.passed === 0);
  return isDoubtful ? { ...plain, cut: true, failing: false } : plain;
}

/** A step that only reads the output of the step before it. */
const isFilter = ({ words }) => /^(tail|head|grep|tee|cat|sed|awk)$/.test(words[0]);

/** The steps of a command without its changes of folder and its filters. */
const mainSteps = (command) => commandSteps(command, "/").filter((s) => /\w/.test(s.raw) && !isFilter(s));

/**
 * The rows of one command of a `## Commands` row: one for each step, without its folder and its filters. `open` when a
 * placeholder continues the last word of the command, so that the row stands for any value.
 */
export function rowsOf(key, command) {
  const text = command.split(/[<{]/)[0];
  const steps = mainSteps(text).filter((s) => s.words.length);
  const isOpen = text !== command && !/\s$/.test(text);
  return steps.map(({ raw }, i) => ({ key, command: raw, open: isOpen && i === steps.length - 1 }));
}

/** The rows that name a test run: `gate:*` and `test`; `lint` can start with the same program. */
export const isTestKey = (key) => /^(gate:\w+|test)$/.test(key);

/** Whether a command has a step that is a known test runner (`go test`, `pytest`, `npm test`). */
export const isTestRunner = (command) => commandSteps(command, "/").some((s) => isSureRunner(runnerOf(textOf(s.words)).runner));

/** Whether a command does nothing but its one test run, so that its time is the time of the run. */
export const isOnlyStep = (command) => mainSteps(command).length === 1;

/**
 * The test runs of a command, one for each different step (the last run of a step wins): what the step is (testOf)
 * and its counts. A run whose summary was cut (`| tail`, `| grep`) is recorded too, as `cut`, so that an older green run
 * never stands for it; it is `failing` when a failure marker is still in the output (D-20261129-29e5). Green counts are
 * `cut` too when the output shows an error or a part of the summary only, and the exit code is not the test's. `exit` ("ok",
 * "failed" or null) counts as far as it belongs to the tests (exitFor). `context` is the other commands of the row in a
 * gate run, `{ command, dir }` each: they make no run, and they make the row whole for a step that is read alone.
 */
export function readTestSteps(command, rawOutput, rows = [], cwd = "/", exit = null, context = []) {
  const output = withoutColour(rawOutput);
  const found = testsOf(command, rows, cwd, context);
  const steps = found.tests;
  const own = exitFor(command, found, cwd, exit);
  const summaries = summariesIn(output);
  const direct = new Set(steps.map((s) => s.kind).filter((k) => k !== "any"));
  const isRed = summaries.some((x) => x.failed > 0);
  const isFailing = !isRed && FAILURE.test(output);
  const isTrouble = isFailing || (!isRed && TROUBLE.test(output));
  const runs = new Map();
  for (const kind of new Set(steps.map((s) => s.kind))) {
    const mine = steps.filter((s) => s.kind === kind);
    const counts = countsFor(mine, summaries.filter((x) => (kind === "any" ? !direct.has(x.kind) : x.kind === kind)));
    mine.forEach((s, i) => runs.set(s.key, { ...s, ...withExit(readCounts(counts[i], { isFailing, isTrouble, exit: own }), own, isRed || isFailing) }));
  }
  return [...runs.values()];
}

/** The steps of readTestSteps that are test runs. */
export const readTestRuns = (...args) => readTestSteps(...args).filter(isTestRun);
