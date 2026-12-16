/**
 * The gate runner of shark:code-health: `health.mjs gate <key>` runs the steps of a `gate:*` or `test` row one after
 * the other, keeps the full output of each step in a log, and records each step that ended with an exit code through
 * recordGateStep. The record keeps one owner (testAnswer in health.mjs): this module never derives a test state itself.
 * health.mjs gives the functions that it owns as `kit`, so this module does not import health.mjs.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, freemem, homedir, loadavg, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { hasPlaceholder, isNoneRow, PLACEHOLDER, repositories } from "./project.mjs";
import { hash } from "./sarif.mjs";
import { HAS_GROUPS, shq, WATCHER } from "./shell-group.mjs";
import { FAILURE, isTestKey, isTestRunner } from "./test-runs.mjs";
import { dataDir, toolEnv } from "./toolenv.mjs";

const DEFAULT_TIMEOUT_MIN = 10;
const KEPT_RUNS = 10;
const KILL_AFTER_MS = 5000;
const MAX_READ = 32 * 1024 * 1024;
const MAX_FAILING = 10;
const LINE_CHARS = 160;
const OWNER_RULE = `A check that can run longer than ${DEFAULT_TIMEOUT_MIN} min needs the owner's OK. After the OK, run it again with --timeout <minutes>.`;
const MAX_TIMEOUT_MIN = Math.floor((2 ** 31 - 1) / 60_000);
const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143 };
const EXIT = { PASSED: 0, FAILED: 1, USAGE: 2, MISSING: 3, ERROR: 4, TIMEOUT: 124 };

/** An error that ends the run with an exit code and a text. */
class GateError extends Error {
  constructor(code, text) {
    super(text);
    this.code = code;
  }
}

const isCd = (command) => /^cd(\s|$)/.test(command);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

const SWITCHES = new Map([["--keep-going", "keepGoing"], ["--json", "json"]]);
const OPTIONS = new Map([["--repo", "repo"], ["--timeout", "timeoutMin"]]);

/**
 * Reads the arguments after `gate`: the key, the values for a placeholder and the flags. A word that is no known flag is a value.
 *
 * @param argv - The arguments after `gate`.
 * @returns `key`, `values`, `repo`, `timeoutMin`, `keepGoing` and `json`, or `{ error }` for a flag with no usable value.
 */
export function parseGateArgs(argv) {
  const out = { key: null, values: [], repo: null, timeoutMin: null, keepGoing: false, json: false };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    if (SWITCHES.has(word)) out[SWITCHES.get(word)] = true;
    else if (!OPTIONS.has(word)) words.push(word);
    else if (argv[i + 1] === undefined) return { error: `${word} needs a value` };
    else out[OPTIONS.get(word)] = argv[++i];
  }
  out.timeoutMin = out.timeoutMin === null ? null : Number(out.timeoutMin);
  if (out.timeoutMin !== null && !(out.timeoutMin > 0 && out.timeoutMin <= MAX_TIMEOUT_MIN)) return { error: `--timeout is a number of minutes above 0 and at most ${MAX_TIMEOUT_MIN} min` };
  [out.key, ...out.values] = words;
  return out.key ? out : { error: "give the key of a row: fast, full, scoped, test or gate:<name>" };
}

const isOtherRow = (project, name) => Object.hasOwn(project.commands, name) || [project.text, project.localText].some((text) => isNoneRow(text, name));

/** The `## Commands` key of a name: `fast` is `gate:fast`; the name of a row that is no test row is a usage error. */
function keyOf(project, name) {
  const key = isTestKey(name) ? name : `gate:${name}`;
  if (!isTestKey(key) || (key !== name && isOtherRow(project, name))) throw new GateError(EXIT.USAGE, `the gate runner runs only gate:* and test rows, not \`${name}\`.`);
  return key;
}

/** The project of the run: the one of the folder, or the repository that `--repo` names in a workspace folder. */
function projectOf(kit, cwd, repo) {
  const project = kit.loadProject(cwd);
  if (!repo) return project;
  const known = repositories(project.text, project.root);
  const found = known.find((r) => r.name === repo);
  if (!found) throw new GateError(EXIT.USAGE, `no repository \`${repo}\` in ## Repositories (${known.map((r) => r.name).join(", ") || "none"}).`);
  return kit.loadProject(found.path);
}

/** The commands of a row with the values in place of the first placeholder of each command. */
function commandsOf(project, key, values) {
  const commands = project.commands[key];
  if (!commands) {
    const isOff = [project.text, project.localText].some((text) => isNoneRow(text, key));
    throw new GateError(EXIT.MISSING, isOff ? `the project turned ${key} off (AGENTS.md › ## Commands › ${key} is none).` : `the row ${key} is missing or is a placeholder: fill AGENTS.md › ## Commands › ${key}.`);
  }
  const needsValues = commands.some(hasPlaceholder);
  if (needsValues && !values.length) throw new GateError(EXIT.USAGE, `${key} has a placeholder: give its values after the key.`);
  if (!needsValues && values.length) throw new GateError(EXIT.USAGE, `${key} has no placeholder: remove the values.`);
  const text = values.map(shq).join(" ");
  return commands.map((c) => c.replace(PLACEHOLDER, () => text));
}

/** The plan of a row: a folder change or a command to run, in order. Refuses a `cd` that the runner cannot follow. */
function planOf(commands) {
  return commands.map((command) => {
    if (!isCd(command)) return { command };
    const args = command.split(/\s+/).slice(1);
    if (args.length !== 1 || /[$`]/.test(command)) throw new GateError(EXIT.USAGE, "the runner cannot follow this cd; put the folder in ## Commands as a plain path.");
    return { command, cd: args[0] };
  });
}

const folderBase = (kit, project) => (project.gitDir ? join(kit.cacheDir(project), "gate") : join(tmpdir(), `shark-gate-${hash(project.root, 12)}`));
const slugOf = (key) => key.replace(":", "-");
const runFolders = (base, key) => (existsSync(base) ? readdirSync(base).filter((n) => new RegExp(`^${slugOf(key)}-\\d{8}T\\d{6}(-\\d+)?$`).test(n)).sort() : []);

/** The newest run of a key that ended (`ms`, `result`, `limitMin`), or null when there is none. */
function lastRun(kit, project, key) {
  const base = folderBase(kit, project);
  for (const name of runFolders(base, key).reverse()) {
    try {
      const run = JSON.parse(readFileSync(join(base, name, "run.json"), "utf8"));
      if (["passed", "failed", "timeout"].includes(run.result)) return run;
    } catch {
      /* a folder with no readable run.json is no finished run */
    }
  }
  return null;
}

/** Makes the folder of a new run and deletes the oldest runs of the key, so that KEPT_RUNS are left. */
function newRunFolder(kit, project, key) {
  const base = folderBase(kit, project);
  try {
    mkdirSync(base, { recursive: true });
    for (const old of runFolders(base, key).slice(0, 1 - KEPT_RUNS)) rmSync(join(base, old), { recursive: true, force: true });
    const stamp = `${slugOf(key)}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
    for (let n = 0; ; n++) {
      const folder = join(base, n ? `${stamp}-${String(n).padStart(3, "0")}` : stamp);
      if (!existsSync(folder)) return mkdirSync(folder) ?? folder;
    }
  } catch (e) {
    throw new GateError(EXIT.ERROR, `the log folder cannot be written (${base}): ${e.message}`);
  }
}

/** The environment of a step: no git hook variables, and the shark tool folders after the project's own PATH. */
function stepEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|INDEX_FILE|WORK_TREE|PREFIX)$/.test(name)));
  return toolEnv(env, dataDir(env), { last: true });
}

const signalGroup = (pid, signal) => {
  try {
    process.kill(HAS_GROUPS ? -pid : pid, signal);
  } catch {
    /* every process of the group ended */
  }
};

/** Starts the shell of one step in a process group of its own; the group ends when this process is gone. */
function spawnStep(command, { dir, env, fd }) {
  const script = HAS_GROUPS ? `${WATCHER}\nwatcher=$!\nsh -c "$1"\nstatus=$?\nkill $watcher 2>/dev/null\nexit $status` : command;
  const args = HAS_GROUPS ? ["-c", script, "gate", command] : ["-c", script];
  return spawn("sh", args, { cwd: dir, env, stdio: ["ignore", fd, fd], detached: HAS_GROUPS });
}

/** Ends the running step: SIGTERM to its group, then SIGKILL after KILL_AFTER_MS. `why` is "timeout" or a signal name. */
function stopRun(run, why) {
  run.why ??= why;
  const { child } = run;
  if (!child || child.exitCode !== null || run.killer) return;
  signalGroup(child.pid, "SIGTERM");
  run.killer = setTimeout(() => signalGroup(child.pid, "SIGKILL"), KILL_AFTER_MS);
  run.killer.unref();
}

/** Runs one step with its output in `logPath`; the exit code, or null when the step was ended or did not start. */
function execute(run, command, dir, logPath) {
  const fd = openSync(logPath, "w");
  return new Promise((done, fail) => {
    const left = run.deadline - Date.now();
    const child = spawnStep(command, { dir, env: run.env, fd });
    run.child = child;
    const timer = setTimeout(() => stopRun(run, "timeout"), Math.max(left, 0));
    child.on("error", (e) => fail(new GateError(EXIT.ERROR, `sh cannot start: ${e.message}`)));
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(run.killer);
      run.killer = null;
      if (run.why) signalGroup(child.pid, "SIGKILL");
      run.child = null;
      closeSync(fd);
      done(code);
    });
  }).catch((e) => {
    closeSync(fd);
    throw e;
  });
}

const MB = 1024 * 1024;

/** The load of the machine now: the 1-minute load average, the CPU count, and the free and total memory in MB. */
const machineLoad = () => ({ load1: loadavg()[0], cpus: availableParallelism(), freeMb: Math.round(freemem() / MB), totalMb: Math.round(totalmem() / MB) });

/**
 * The summary line that warns of a machine that was busy before the run (D-20261215-0fc0), or null. The end sample
 * also holds the load of the run itself, so it does not count.
 *
 * @param load - The machine load at the `start` of the run, as machineLoad gives it.
 * @returns The line when the load is above the CPU count, else null.
 *
 * @example
 * ```js
 * loadNote({ start: { load1: 96, cpus: 16 } }); // "  load: 96.0 on 16 CPUs before the run. A timeout ..."
 * ```
 */
export function loadNote({ start }) {
  return start.load1 > start.cpus ? `  load: ${start.load1.toFixed(1)} on ${start.cpus} CPUs before the run. A timeout or a slow test in this run can come from the load, not from the code.` : null;
}

/** The output of a log: the whole file up to MAX_READ, else its last MAX_READ bytes. */
function readLog(path) {
  const fd = openSync(path, "r");
  try {
    const length = Math.min(fstatSync(fd).size, MAX_READ);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, fstatSync(fd).size - length);
    return buffer.toString("utf8", 0, read);
  } finally {
    closeSync(fd);
  }
}

const contextOf = (commands, index, dir) => commands.filter((c, i) => i !== index && !isCd(c) && !isTestRunner(c)).map((command) => ({ command, dir }));

/** Runs and records one step; the step as the result shows it. `at` is the place of the step in the row. */
async function runStep(run, { command, index, at, dir }) {
  const logPath = join(run.folder, `step-${index + 1}.log`);
  const { kit } = run;
  const code = run.project.gitDir ? kit.codeFingerprint(kit.loadProject(dir)) : null;
  const started = Date.now();
  const status = await execute(run, command, dir, logPath);
  const ms = Date.now() - started;
  const step = { command, dir, exit: status, ms, log: logPath, recorded: false, status: "failed" };
  if (run.why) return { ...step, exit: null, status: run.why === "timeout" ? "timeout" : "interrupted" };
  step.status = status === 0 ? "ok" : "failed";
  if (!run.project.gitDir) return step;
  const changed = kit.codeFingerprint(kit.loadProject(dir)) !== code;
  const record = changed ? null : kit.recordGateStep(dir, command, readLog(logPath), { exit: step.status, ms, code, context: contextOf(run.commands, at, dir) });
  return { ...step, recorded: !changed, changed, run: record ?? undefined };
}

/** The words that the summary uses for the end of a step. */
function wordsOf(step, minutes, counts = true) {
  const detail = { ok: [seconds(step.ms)], failed: [`exit ${step.exit}`, seconds(step.ms)] }[step.status] ?? [];
  const found = counts ? countsOf(step) : null;
  if (found) detail.push(found);
  const text = { timeout: `timed out after ${minutes} min`, interrupted: "stopped by the user", "not run": "not run" }[step.status];
  return text ?? `${step.status} (${detail.join(", ")})`;
}

function countsOf({ run, status }) {
  if (!run) return null;
  if (run.passed !== null && run.passed !== undefined) return `${run.passed} passed, ${run.failed} failed`;
  return run.cut && status === "ok" ? "no counts: the exit code decides" : null;
}

/** At most MAX_FAILING output lines of a log that mark a failed test, each cut to LINE_CHARS, and how many more there are. */
function failingLines(logPath) {
  const found = readLog(logPath).split("\n").filter((line) => FAILURE.test(line));
  return { shown: found.slice(0, MAX_FAILING).map((line) => line.trim().slice(0, LINE_CHARS)), more: Math.max(0, found.length - MAX_FAILING) };
}

const RESULT_TEXT = {
  passed: (run) => `passed. ${run.steps.length} ${run.steps.length === 1 ? "step" : "steps"} ok.`,
  failed: (run) => `failed. Step ${run.steps.findIndex((s) => s.status === "failed") + 1} of ${run.steps.length} failed.`,
  timeout: (run) => `timed out after ${run.timeoutMin} min. ${OWNER_RULE}`,
  interrupted: () => "stopped by the user.",
};

/** The lines that tell what the run did to the test record. */
function recordLines(run, tests) {
  if (!tests) return ["  not recorded: nothing is recorded outside git."];
  const lines = run.steps.flatMap((s, i) => (s.changed ? [`  not recorded: the source code changed during step ${i + 1}.`] : []));
  const { state, coverage } = tests;
  const line = run.kit.testsLine ? run.kit.testsLine(run.kit.loadProject(run.project.root), tests) : `tests: ${state}${coverage ? ` (${coverage})` : ""}. This is the test state of the code as it is now.`;
  return [...lines, `  ${line}`];
}

/** The summary of a finished run: its `lines`, and the `failing` lines, the `log` and the `tests` answer that they show. */
function summaryOf(run, result) {
  const first = run.steps.find((s) => s.status === "failed");
  const { shown, more } = first?.log ? failingLines(first.log) : { shown: [], more: 0 };
  const log = first?.log ?? run.folder;
  const tests = run.project.gitDir ? run.kit.testAnswer(run.kit.loadProject(run.project.root), "working") : null;
  const steps = run.steps.map((s, i) => `  step ${i + 1}: ${wordsOf(s, run.timeoutMin)}: ${s.command}`);
  const failing = [...shown.map((line) => `  failing: ${line}`), ...(more ? [`  failing: and ${more} more, see the log`] : [])];
  const note = loadNote(run.load);
  const lines = [`shark gate ${run.key}: ${RESULT_TEXT[result](run)}`, ...steps, ...failing, ...(note ? [note] : []), `  log: ${log}`, ...recordLines(run, tests)];
  return { lines, failing: shown, log, tests };
}

const resultOf = (run) => {
  if (run.why === "timeout") return "timeout";
  if (run.why) return "interrupted";
  return run.steps.some((s) => s.status === "failed") ? "failed" : "passed";
};

const exitCodeOf = (run, result) => ({ passed: EXIT.PASSED, failed: EXIT.FAILED, timeout: EXIT.TIMEOUT, interrupted: SIGNAL_CODES[run.why] })[result];

function cdTarget(dir, arg) {
  const target = resolve(dir, arg.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(target)) throw new GateError(EXIT.USAGE, `cd: no folder ${target}.`);
  return target;
}

/** Runs the plan, step by step, until a step fails (unless `keepGoing`), the time ends, or a signal comes. */
async function runPlan(run, plan, { keepGoing, progress }) {
  let dir = run.project.root;
  const commands = plan.filter((item) => !item.cd);
  run.steps = commands.map(({ command }) => ({ command, dir: null, exit: null, ms: 0, log: null, recorded: false, status: "not run" }));
  let index = 0;
  for (const [at, item] of plan.entries()) {
    if (item.cd) {
      dir = cdTarget(dir, item.cd);
      continue;
    }
    if (run.deadline <= Date.now()) stopRun(run, "timeout");
    const stop = run.why || (!keepGoing && run.steps.some((s) => s.status === "failed"));
    if (stop) break;
    run.steps[index] = await runStep(run, { command: item.command, index, at, dir });
    progress(`shark gate: step ${index + 1} of ${commands.length} ended: ${wordsOf(run.steps[index], run.timeoutMin, false)}: ${item.command}`);
    index++;
  }
}

function writeRunJson(run, result, ms) {
  const steps = run.steps.map(({ command, dir, exit, ms: stepMs, status }) => ({ command, dir, exit, ms: stepMs, status }));
  writeFileSync(join(run.folder, "run.json"), `${JSON.stringify({ key: run.key, at: new Date().toISOString(), ms, limitMin: run.timeoutMin, result, steps, load: run.load })}\n`);
}

/** The words for a last run that was longer than the default limit, or null: it took longer, or it stopped at a limit that long. */
function longRunText(last) {
  if (!last) return null;
  if (last.result === "timeout" && last.limitMin >= DEFAULT_TIMEOUT_MIN) return `The last run stopped at its limit of ${last.limitMin} min.`;
  return last.ms > DEFAULT_TIMEOUT_MIN * 60_000 ? `The last run took ${Math.round(last.ms / 60_000)} min.` : null;
}

/** Refuses a key whose last run was longer than the default limit, when no `--timeout` is given. */
function checkLongRun(kit, project, key, timeoutMin) {
  const text = timeoutMin === null ? longRunText(lastRun(kit, project, key)) : null;
  if (text) throw new GateError(EXIT.USAGE, `shark gate ${key}: refused. ${text} ${OWNER_RULE}`);
}

/** Starts the run: the project, the plan and the state that the steps share. */
function startRun(args, cwd, kit) {
  const project = projectOf(kit, cwd, args.repo);
  const key = keyOf(project, args.key);
  const commands = commandsOf(project, key, args.values);
  const plan = planOf(commands);
  checkLongRun(kit, project, key, args.timeoutMin);
  const timeoutMin = args.timeoutMin ?? DEFAULT_TIMEOUT_MIN;
  const run = { kit, key, project, plan, commands, timeoutMin, deadline: Date.now() + timeoutMin * 60_000, env: stepEnv(), folder: newRunFolder(kit, project, key), why: null, child: null, killer: null, steps: [], load: { start: machineLoad(), end: null } };
  return run;
}

async function runGate(args, cwd, { kit, write }) {
  const run = startRun(args, cwd, kit);
  const started = Date.now();
  const handlers = Object.keys(SIGNAL_CODES).map((name) => [name, () => stopRun(run, name)]);
  handlers.forEach(([name, handler]) => process.on(name, handler));
  try {
    await runPlan(run, run.plan, { keepGoing: args.keepGoing, progress: args.json ? () => {} : (line) => write(`${line}\n`) });
  } finally {
    handlers.forEach(([name, handler]) => process.removeListener(name, handler));
  }
  run.load.end = machineLoad();
  const result = resultOf(run);
  writeRunJson(run, result, Date.now() - started);
  return { run, result };
}

/**
 * Runs a gate row, prints its summary, and gives the exit code.
 *
 * @param argv - The arguments after `gate`.
 * @param kit - The functions of health.mjs that own the project, the record and the answer.
 * @param cwd - The folder of the call.
 * @returns The exit code: 0 passed, 1 failed, 2 usage, 3 row missing, 4 runner error, 124 timeout, 130 or 143 signal.
 *
 * @example
 * ```js
 * const code = await gateMain(["fast", "--keep-going"], kit);
 * ```
 */
export async function gateMain(argv, kit, cwd = process.cwd()) {
  const args = parseGateArgs(argv);
  const write = (text) => process.stdout.write(text);
  const finish = (code, text, gate) => {
    if (args.json) write(`${JSON.stringify({ code, text, gate })}\n`);
    else (code === EXIT.USAGE || code === EXIT.MISSING || code === EXIT.ERROR ? process.stderr : process.stdout).write(`${text}\n`);
    return code;
  };
  if (args.error) return finish(EXIT.USAGE, `shark gate: ${args.error}`);
  try {
    const { run, result } = await runGate(args, cwd, { kit, write });
    const { lines, failing, log, tests } = summaryOf(run, result);
    const steps = run.steps.map(({ command, dir, status, exit, ms, run: counted, log: stepLog, recorded }) => ({ command, dir, status, exit, ms, passed: counted?.passed ?? null, failed: counted?.failed ?? null, log: stepLog, recorded }));
    const gate = { key: run.key, result, steps, failing, log, tests, load: run.load };
    return finish(exitCodeOf(run, result), lines.join("\n"), gate);
  } catch (e) {
    if (e instanceof GateError) return finish(e.code, e.message);
    throw e;
  }
}
