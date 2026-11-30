/**
 * Test runs, for shark:code-health: is a shell command a test run, and what pass and fail counts does its output
 * give. The hook hooks/test-results.mjs records the last run (health.mjs recordTestRun), and `health.mjs grade` adds
 * it to the grade: failing tests cap the overall grade at C (owner decision 2026-11-29). Before, the side pane read
 * the counts itself, so the pane and the CLI grade could disagree.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";

const numbers = (text, re) => [...text.matchAll(re)].map((m) => Number(m[1]));
const sum = (list) => list.reduce((a, b) => a + b, 0);
const count = (text, re) => (text.match(re) ?? []).length;

/** The summaries of a runner that prints the pass and the fail count on two lines: one for each run, in order. */
const pairs = (pass, fail) => (t) => {
  const passed = numbers(t, pass);
  const failed = numbers(t, fail);
  return Array.from({ length: Math.max(passed.length, failed.length) }, (_, i) => ({ passed: passed[i] ?? 0, failed: failed[i] ?? 0 }));
};

/** The summaries of a runner that prints both counts on one line. */
const oneLine = (line, pass, fail) => (t) =>
  t.split("\n").filter((l) => line.test(l)).map((l) => ({ passed: Number(pass.exec(l)?.[1] ?? 0), failed: Number(fail.exec(l)?.[1] ?? 0) }));

// One reader for each kind of summary: every summary in the output, in order.
const READERS = [
  // node --test: "ℹ pass 5" and "ℹ fail 0".
  { kind: "node", read: pairs(/^ℹ pass (\d+)$/gm, /^ℹ fail (\d+)$/gm) },
  // TAP (node --test-reporter=tap, tap, many runners): "# pass 4" and "# fail 2", last in the output.
  { kind: "node", read: pairs(/^# pass (\d+)$/gm, /^# fail (\d+)$/gm) },
  // vitest: "Tests  2 failed | 118 passed (120)".
  { kind: "vitest", read: oneLine(/^\s*Tests\s+(\d+ failed( \| )?)?(\d+ passed)?/, /(\d+) passed/, /(\d+) failed/) },
  // jest: "Tests:       2 failed, 118 passed, 120 total".
  { kind: "jest", read: oneLine(/^Tests:\s+/, /(\d+) passed/, /(\d+) failed/) },
  // pytest: "==== 3 failed, 120 passed in 1.20s ====".
  { kind: "pytest", read: oneLine(/^=+ .*\d+ (passed|failed).* in [\d.]+s/, /(\d+) passed/, /(\d+) failed/) },
  // bun and `claude plugin test`: " 76 pass" and " 0 fail" on lines of their own.
  { kind: "bun", read: pairs(/^ (\d+) pass$/gm, /^ (\d+) fail$/gm) },
  // go test -v: one "--- PASS:" or "--- FAIL:" line for each test.
  {
    kind: "go",
    read: (t) => (/^\s*--- (PASS|FAIL): /m.test(t) ? [{ passed: count(t, /^\s*--- PASS: /gm), failed: count(t, /^\s*--- FAIL: /gm) }] : []),
  },
];

/** Every summary in an output: { kind, passed, failed }, in order for each kind. */
const summariesIn = (output) => READERS.flatMap((r) => r.read(output).filter((c) => c.passed + c.failed > 0 || r.kind !== "vitest").map((c) => ({ kind: r.kind, ...c })));

const total = (list) => ({ passed: sum(list.map((x) => x.passed)), failed: sum(list.map((x) => x.failed)) });

// The lines that mark one failed test in the common runners: Node's spec (✖, but not the header of its failing
// list), TAP (not ok), pytest's short summary (FAILED), go test -v (--- FAIL:), vitest and jest (FAIL).
const FAILURE = /^\s*(✖ (?!failing tests:)|not ok \d+|FAILED |--- FAIL: |FAIL\s)/m;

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

/** The command without the bodies of its heredocs: a runner name inside a heredoc is text, not a run. */
function withoutHeredocs(command) {
  const out = [];
  let end = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    out.push(line);
    end = /<<-?\s*['"]?(\w+)['"]?/.exec(line)?.[1] ?? null;
  }
  return out.join("\n");
}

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

/** The test run of one step, or null: its name, the kind of its summary, and what it covers. */
function testOf({ text, dir }, rows) {
  const keyed = rows.find((r) => text.startsWith(r.command));
  const { runner, kind } = runnerOf(text);
  if (!keyed && !runner) return null;
  const own = runner === "node --test" ? 1 : runner.split(" ").length + (text.startsWith("npx ") ? 1 : 0);
  const args = text.replace(NARROW_VALUE, "").split(" ").slice(own).filter((w) => !w.startsWith("-") && !EVERYTHING.has(w));
  return { name: keyed?.key ?? runner, kind, key: `${dir}|${text}`, dir, args, narrow: NARROW.test(` ${text}`) };
}

const testsOf = (command, rows, cwd) => stepsOf(command, cwd).map((step) => testOf(step, rows)).filter(Boolean);

/** The counts of each step of one kind: one summary for each step, else all of them added up, so no red is lost. */
function countsFor(steps, summaries) {
  if (!summaries.length) return steps.map(() => null);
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

/**
 * The test runs of a command, one for each different step (the last run of a step wins): what the step is (testOf)
 * and its counts. A run whose summary was cut (`| tail`, `| grep`) is recorded too, as `cut`, so that an older green run
 * never stands for it; it is `failing` when a failure marker is still in the output (D-20261129-29e5). `exit` ("ok",
 * "failed" or null) counts as far as it belongs to the tests (exitFor).
 */
export function readTestRuns(command, output, rows = [], cwd = "/", exit = null) {
  const steps = testsOf(command, rows, cwd);
  const own = exitFor(command, steps, cwd, exit);
  const summaries = summariesIn(output);
  const direct = new Set(steps.map((s) => s.kind).filter((k) => k !== "any"));
  const isFailing = FAILURE.test(output) && !summaries.some((x) => x.failed > 0);
  const runs = new Map();
  for (const kind of new Set(steps.map((s) => s.kind))) {
    const mine = steps.filter((s) => s.kind === kind);
    const counts = countsFor(mine, summaries.filter((x) => (kind === "any" ? !direct.has(x.kind) : x.kind === kind)));
    mine.forEach((s, i) => runs.set(s.key, { ...s, ...withExit(counts[i] ?? { passed: null, failed: null, cut: true, failing: isFailing }, own) }));
  }
  return [...runs.values()];
}

const globOf = (arg) => new RegExp(`^${arg.replace(/[.+^$(){}|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}(/.*)?$`);

/** Whether a run tested at least what another run tested: the same runner and folder, and all of its paths. */
export function covers(wide, small) {
  if (wide.key === small.key) return true;
  if (wide.narrow || wide.dir !== small.dir || wide.name !== small.name) return false;
  if (!wide.args.length) return true;
  return small.args.length > 0 && small.args.every((a) => wide.args.some((w) => w === a || globOf(w).test(a)));
}
