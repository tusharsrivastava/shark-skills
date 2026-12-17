#!/usr/bin/env node
/**
 * shark:code-health. Runs the analyzers that the project names in AGENTS.md and reports only the findings that are
 * new: not in the committed baseline, not allowed on purpose, and not in the same file at the base commit.
 *
 * Usage:
 *   health.mjs file <path> [--base <ref>] [--near <line>] [--timeout-ms 8000] [--json]
 *   health.mjs diff [--base <ref>] [--json]
 *   health.mjs arch [--json]
 *   health.mjs baseline record [--ref <ref>]
 *   health.mjs baseline compare [--base <ref>]
 *   health.mjs baseline allow <id> --reason <text> [--lane <name>]
 *   health.mjs baseline fold
 *   health.mjs sarif --out <file> [--only sec,arch,cx]
 *   health.mjs review [--base <ref>] [--status] [--json]
 *   health.mjs grade [--force | --cached] [--json]
 *   health.mjs tests dismiss <run> --reason <text> [--json]
 *   health.mjs tests why [--json]
 *   health.mjs tests ignore add <glob> --reason <text> --decision <id> | remove <glob> --reason <text> | list [--json]
 *   health.mjs handoff [--json]
 *   health.mjs project [--json]
 *   health.mjs gate <key> [<value> ...] [--repo <name>] [--timeout <minutes>] [--keep-going] [--no-cache] [--from <n>] [--json]
  health.mjs state [--scope session|live|<base>] [--base <session base>] [--json]
  health.mjs paths [--json]
  health.mjs tips [--json]
  health.mjs operator status --session <id> [--json]
 *
 * Commands come from the `## Commands` table of AGENTS.md (or CLAUDE.md; the rows of .shark/local/AGENTS.md win): `analyze:file`, `analyze:diff`,
 * `arch:check`, `analyze:full`. A cell can hold several commands (several code spans, or `&&`). Each command writes
 * SARIF or Lizard output to stdout, or to `{out}`. Placeholders: `{file}`, `{base}`, `{out}`.
 *
 * Files: `.shark/health-baseline.json` (committed), `.shark/health-allow/<lane>.json` (lane allow entries, folded
 * at merge), `.git/shark-health/` (cache of base-commit results and the last full SARIF; never in a diff).
 *
 * Exit codes: 0 clean; 1 new findings; 2 usage error; 3 a needed command row is missing in AGENTS.md;
 * 4 an analyzer crashed or timed out (no usable output).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { depcruiseToSarif, isDepcruise } from "./depcruise2sarif.mjs";
import { importLinterToSarif, isImportLinter, unreadContracts } from "./importlinter2sarif.mjs";
import { analysisInputs } from "./inputs.mjs";
import { split as splitBackground } from "./background-runs.mjs";
import { checksOf, isSource, securityGaps, starterRule } from "./languages.mjs";
import { openTasks, readTasks, releaseOf, TASKS_STORE, taskText } from "./task-store.mjs";
import { nextVersion, shipState } from "./ship.mjs";
import { COMPLEXITY_DEFAULTS, isBlocking, isWorse, metricsOf } from "./limits.mjs";
import { scanMarkers } from "./markers.mjs";
import { cells, findRoot, isNoneRow, LOCAL_FILES, localFileOf, projectFile, projectText, readCommands, repositories, sectionOf, unquote } from "./project.mjs";
import { readReviewed, recordReviewed, reviewState, signatures } from "./reviewed.mjs";
import { HAS_GROUPS, shq, WATCHER } from "./shell-group.mjs";
import { stepsOf } from "./shell.mjs";
import { cmdTestsIgnore, testInputOf } from "./test-inputs.mjs";
export { testInputOf } from "./test-inputs.mjs";
import { isOnlyStep, isTestKey, readTestSteps, rowsOf } from "./test-runs.mjs";
import { foldAll, gateRunOf, isCounted, isCoveredSilence, isDismissable, isDismissed, isDoubt, isRed, isTestRun, reasonsOf, stateOf, verdictOf } from "./test-record.mjs";
// Other skills reach languages.mjs through this shared file (.dependency-cruiser.cjs, SHARED): doctor uses them.
export { readCommands, repositories } from "./project.mjs";
export { isGateRunner } from "./test-runs.mjs";
export { coveredLanguages, isSource, LANGS, mainLanguages, SECURITY_TOOLS, securityProgram, STARTER_RULES } from "./languages.mjs";
export { foldTasks, LISTS, openTasks, readTasks, releaseOf, TASKS_STORE, taskText, touchedTasks } from "./task-store.mjs";
export { fold as foldDecisions, OPEN as DECISIONS_OPEN, STORE as DECISIONS_STORE } from "./decision-store.mjs";
import { isLizard, lizardToSarif, parseLizard } from "./lizard2sarif.mjs";
import { category, displayRule, fingerprint, flatten, functionsOf, hash, LEVELS, parseSarif, toSarif } from "./sarif.mjs";
import { toolEnv } from "./toolenv.mjs";
import { DEFAULT_GRADE_BUDGETS, grade, withLimitNames, withTests } from "./grade.mjs";
import { isMain } from "./main.mjs";

export const EXIT = { CLEAN: 0, NEW: 1, USAGE: 2, MISSING: 3, ANALYZER: 4 };
export const DEFAULT_BUDGETS = {
  ...COMPLEXITY_DEFAULTS,
  "security.block": "error",
  "digest.max_findings": 5,
  "hook.review": "on",
  "hook.grade": "on",
  ...DEFAULT_GRADE_BUDGETS,
};
// The file of this machine: its `## Commands` rows and `## Quality budgets` win, key by key (LOCAL_FILES of project.mjs).
export { LOCAL_FILES };
const DIGEST_CHARS = 1500;
const MESSAGE_CHARS = 120;

// ---------------------------------------------------------------- project config

/** The `## Quality budgets` values merged over the defaults. */
export function readBudgets(text) {
  return { ...DEFAULT_BUDGETS, ...ownBudgets(text) };
}

/** Only the budgets that `text` sets. */
function ownBudgets(text) {
  const out = {};
  const body = sectionOf(text, "Quality budgets");
  if (!body) return out;
  for (const line of body.split("\n")) {
    const c = cells(line);
    if (!c || c.length < 2) continue;
    const key = unquote(c[0]);
    if (!(key in DEFAULT_BUDGETS)) continue;
    const v = unquote(c[1]);
    out[key] = typeof DEFAULT_BUDGETS[key] === "number" && /^\d+$/.test(v) ? Number(v) : v;
  }
  return out;
}

/** Whether the project opted in to code-health: an `analyze:*` or `arch:check` row with a real command. */
export function optedIn(text) {
  return hasAnalyzeRow(readCommands(text));
}

const hasAnalyzeRow = (commands) => Object.keys(commands).some((k) => /^(analyze:|arch:)/.test(k));

/** Whether a loaded project opted in, from the project file or the local file. */
export function projectOptedIn(project) {
  return hasAnalyzeRow(project.commands);
}

function git(root, args, opts = {}) {
  const r = spawnSync("git", args, { cwd: root, encoding: opts.encoding ?? "utf8", maxBuffer: 256 * 1024 * 1024, input: opts.input });
  return r.status === 0 ? r.stdout : null;
}

/**
 * The paths that `.gitattributes` marks generated (`linguist-generated`, the attribute that GitHub also reads). A tool
 * writes such a file and nobody edits it, so code-health does not review or grade it.
 */
export function generatedPaths(root, paths) {
  if (!paths.length) return new Set();
  const out = git(root, ["check-attr", "-z", "--stdin", "linguist-generated"], { input: paths.join("\0") }) ?? "";
  const parts = out.split("\0");
  const marked = new Set();
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] === "true" || parts[i + 2] === "set") marked.add(parts[i]);
  return marked;
}

/** `paths` without the generated ones (generatedPaths). */
export function withoutGenerated(root, paths) {
  const marked = generatedPaths(root, paths);
  return paths.filter((p) => !marked.has(p));
}

export function loadProject(cwd) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = top ? top.trim() : resolve(cwd);
  const text = projectText(root);
  const file = projectFile(root, ["Commands", "Quality budgets"]);
  const gitDir = top ? git(root, ["rev-parse", "--absolute-git-dir"])?.trim() : null;
  const { file: localFile = null, text: localText = "" } = localFileOf(root) ?? {};
  const commands = { ...readCommands(text), ...readCommands(localText) };
  const budgets = { ...readBudgets(text), ...ownBudgets(localText) };
  return { root, text, file, localFile, localText, commands, budgets, gitDir };
}

// ---------------------------------------------------------------- analyzers


/**
 * The SARIF log of one command's output (SARIF, Lizard, dependency-cruiser JSON or the import-linter report), or the
 * reason there is none. Both when only a part of the output was read.
 */
function parseOutput({ text, cmd, status, stderr, budgets, cwd }) {
  const sarif = parseSarif(text);
  if (sarif) return { log: sarif };
  if (isLizard(text) || (status === 0 && checksOf(cmd).complexity && !String(text).trim())) {
    const fns = String(text).trim() ? parseLizard(text) : [];
    if (fns === null) return { error: `\`${cmd.split(" ")[0]}\` output could not be read` };
    return { log: lizardToSarif(fns, budgets), duplicateRate: duplicateRateIn(text) };
  }
  if (isDepcruise(text)) return { log: depcruiseToSarif(JSON.parse(text), (f) => readSource(cwd, f)) };
  if (isImportLinter(text)) return { log: importLinterToSarif(text, (f) => readSource(cwd, f)), error: unreadError(text) };
  return { error: `\`${cmd.split(" ")[0]}\` ${failureOf(status, stderr)}` };
}

/** The error of an import-linter report with broken contracts that were not read, or null. */
function unreadError(text) {
  const unread = unreadContracts(text);
  return unread.length ? `import-linter: broken contract not read: ${[...new Set(unread)].join(", ")}` : null;
}

/** The duplicate rate in percent that `lizard -Eduplicate` prints last, or null. */
const duplicateRateIn = (text) => {
  const m = /^Total duplicate rate: ([\d.]+)%$/m.exec(text);
  return m ? Number(m[1]) : null;
};

/** Why a command gave no output that health.mjs reads. */
function failureOf(status, stderr) {
  const node = /node version \(([^)]+)\) is not supported[\s\S]*?versions:\s*(\S+)/i.exec(stderr ?? "");
  if (node) return `does not run on this Node version (${node[1]}); it needs ${node[2]}`;
  return status === 127 || /not found/i.test(stderr ?? "") ? "not installed" : `exit ${status}, no SARIF or Lizard output`;
}

/** A repository file's text, or null; only paths inside `cwd`. */
function readSource(cwd, file) {
  const p = resolve(cwd ?? ".", file);
  return p.startsWith(resolve(cwd ?? ".") + "/") && existsSync(p) ? readFileSync(p, "utf8") : null;
}

/** Adds a command that gave no log to the result of one side. */
function failed(side, cmd, error) {
  side.errors.push(error);
  side.failedCmds.push(cmd);
}

/** The shell text that runs one command for one side in the background; `f` gives the path of each output file. */
function shellPart(cmd, vars, f) {
  const line = cmd
    .replace(/\{file\}/g, vars.file !== undefined ? shq(vars.file) : "{file}")
    .replace(/\{base\}/g, vars.base !== undefined ? shq(vars.base) : "{base}")
    .replace(/\{out\}/g, shq(f("out")));
  return `( ( ${line} ) > ${shq(f("stdout"))} 2> ${shq(f("stderr"))}; echo $? > ${shq(f("rc"))} ) &`;
}

/** Reads the output files of one command into the result of one side. */
function addOutput(side, cmd, f, { timedOut, budgets, cwd }) {
  const read = (name) => (existsSync(f(name)) ? readFileSync(f(name), "utf8") : "");
  if (timedOut && !existsSync(f("rc"))) return failed(side, cmd, `\`${cmd.split(" ")[0]}\` timed out`);
  const status = Number(read("rc").trim() || 1);
  const text = cmd.includes("{out}") && existsSync(f("out")) ? read("out") : read("stdout");
  const out = parseOutput({ text, cmd, status, stderr: read("stderr"), budgets, cwd });
  side.duplicateRate ??= out.duplicateRate ?? null;
  if (out.log) side.logs.push(out.log);
  if (out.error) failed(side, cmd, out.error);
}

const ROW_LIMIT_MS = 10 * 60_000;

/**
 * Runs shell parts at the same time, in a process group of their own, and waits for them. True when the time was over.
 * No analyzer outlives the limit or this process; Windows has no process groups, so there only the shell ends.
 */
function runParts(parts, { cwd, env, timeoutMs }) {
  const started = parts.map((part) => `${part}\nparts="$parts $!"`);
  const script = [...started, ...(HAS_GROUPS ? [WATCHER, "watcher=$!"] : []), "wait $parts", ...(HAS_GROUPS ? ["kill $watcher"] : [])].join("\n");
  const r = spawnSync("sh", ["-c", script], { cwd, env, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", detached: HAS_GROUPS });
  const timedOut = r.error?.code === "ETIMEDOUT" || r.signal === "SIGKILL";
  if (timedOut && HAS_GROUPS && r.pid) endGroup(r.pid);
  return timedOut;
}

function endGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* every process of the group ended */
  }
}

/** Programs that only read the code, so their order does not matter. */
const ANALYZERS = /^(opengrep|semgrep|lizard)\s[^;&|\n]*$/;

/** The commands of a row in groups that run one after the other: [command, its index in the row]. With several sides the sides already fill the machine. */
function groupsOf(cmds, sides) {
  const groups = [];
  cmds.forEach((cmd, i) => {
    const last = groups.at(-1);
    if (last && sides.length === 1 && ANALYZERS.test(cmd) && ANALYZERS.test(last[0][0])) last.push([cmd, i]);
    else groups.push([[cmd, i]]);
  });
  return groups;
}

/**
 * Runs the commands of one row for several sides at the same time (for example the working copy and the base
 * version of a file). Each command runs once for each side, in parallel. The commands of the row run in order;
 * for one side, analyzers that only read the code (ANALYZERS) and follow each other run at the same time.
 *
 * @param {string[]} cmds The commands.
 * @param {{ file?: string, base?: string }[]} sides Placeholder values, one set for each side.
 * The commands run with the shark tool folder first on PATH (toolenv.mjs), so `opengrep` and `lizard` need no PATH
 * setup on the machine.
 * @returns {{ log: object, errors: string[], failedCmds: string[], failed: boolean }[]} One result for each side:
 *   `failedCmds` is the command of each error; `failed` when no command gave a log.
 */
export function runSides(cmds, sides, { cwd, timeoutMs = ROW_LIMIT_MS, budgets = DEFAULT_BUDGETS, env = toolEnv() } = {}) {
  const deadline = Date.now() + timeoutMs;
  const res = sides.map(() => ({ logs: [], errors: [], failedCmds: [], duplicateRate: null }));
  const tmp = mkdtempSync(join(tmpdir(), "shark-health-"));
  try {
    for (const group of groupsOf(cmds, sides)) {
      const left = deadline - Date.now();
      if (left <= 0) {
        for (const [cmd] of group) res.forEach((r) => failed(r, cmd, `timed out before \`${cmd.split(" ")[0]}\``));
        continue;
      }
      const file = (i, k, name) => join(tmp, `${name}-${i}-${k}`);
      const parts = group.flatMap(([cmd, i]) => sides.map((vars, k) => shellPart(cmd, vars, (name) => file(i, k, name))));
      const timedOut = runParts(parts, { cwd, env, timeoutMs: left });
      for (const [cmd, i] of group) res.forEach((side, k) => addOutput(side, cmd, (name) => file(i, k, name), { timedOut, budgets, cwd }));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return res.map((r) => ({ log: { version: "2.1.0", runs: r.logs.flatMap((l) => l.runs) }, errors: r.errors, failedCmds: r.failedCmds, duplicateRate: r.duplicateRate, failed: r.logs.length === 0 && r.errors.length > 0 }));
}

/** Runs the commands of one row once. */
export function runRow(cmds, vars, opts = {}) {
  return runSides(cmds, [vars], opts)[0];
}

// ---------------------------------------------------------------- baseline

const baselinePath = (root) => join(root, ".shark", "health-baseline.json");

export function loadBaseline(root) {
  const p = baselinePath(root);
  let b = { version: 1, files: {}, allow: [] };
  if (existsSync(p)) {
    try {
      b = { ...b, ...JSON.parse(readFileSync(p, "utf8")) };
    } catch {
      /* a broken baseline counts as none */
    }
  }
  const laneDir = join(root, ".shark", "health-allow");
  if (existsSync(laneDir)) {
    for (const name of readdirSync(laneDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const lane = JSON.parse(readFileSync(join(laneDir, name), "utf8"));
        b.allow = [...b.allow, ...(lane.allow ?? [])];
      } catch {
        /* skip a broken lane file */
      }
    }
  }
  return b;
}

/** Writes a JSON file with the 2-space indent and the final newline that formatters such as Prettier keep as they are (T-20261204-da81). */
function writeJson(p, obj) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 2) + "\n");
}

/** The format of the cached analyses. Change it when the function keys or the fingerprints change. */
const CACHE_FORMAT = "4"; // 4: the result says whether a complexity command ran

/**
 * Function keys: file + name + order among the functions of the same name in that file. `source` is the text of the
 * file, or a function that returns the text of a repo file (for functions of several files).
 */
export function functionKeys(functions, source = "") {
  const texts = new Map();
  const linesOf = (file) => {
    if (!texts.has(file)) texts.set(file, String((typeof source === "function" ? source(file) : source) ?? "").split(/\r?\n/));
    return texts.get(file);
  };
  const n = new Map();
  return functions.map((f) => {
    const lines = linesOf(f.file);
    // An anonymous function has no name to follow, so its first line names it: an edit that adds another anonymous
    // function above it does not move it to a different key.
    const anon = /^\(?anonymous\)?$/i.test(f.name) ? `@${hash((lines[f.start - 1] ?? "").trim(), 8)}` : "";
    const base = `${f.file}::${f.name}${anon}`;
    const k = n.get(base) ?? 0;
    n.set(base, k + 1);
    return { ...f, key: `${base}#${k}` };
  });
}

// ---------------------------------------------------------------- one-side analysis

export function cacheDir(project) {
  return project.gitDir ? join(project.gitDir, "shark-health") : join(project.root, ".shark", ".cache");
}

const EMPTY = { findings: [], functions: [], errors: [], failed: false };

/**
 * The cache file of one analysis: the content (a blob id or a hash of the text), the path (the findings carry it),
 * the commands, the rules, the tool configuration and the budgets. A change to any of them is another file. Null when
 * the commands can read other files too (inputs.mjs): the result is then not cached.
 */
function cacheFileOf(project, relPath, content, cmds) {
  const inputs = analysisInputs(project.root, cmds, project);
  if (!inputs.isListed) return null;
  const key = [CACHE_FORMAT, content, relPath, cmds.join("\n"), inputs.stamp, JSON.stringify(project.budgets)].join("|");
  return join(cacheDir(project), "cache", `${hash(key)}.json`);
}

/** The cached result in `cacheFile`, or null. */
function cached(cacheFile) {
  if (!cacheFile || !existsSync(cacheFile)) return null;
  try {
    return JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Prepares one side of a file: the working copy, or its content at a ref (a temp copy at the same relative path).
 * Returns { done } when the result is known without a run (cached, or no such file at the ref).
 */
function prepareSide(project, relPath, ref, cmds) {
  const { root } = project;
  if (!ref) {
    const target = join(root, relPath);
    const text = existsSync(target) ? readFileSync(target, "utf8") : "";
    const cacheFile = cacheFileOf(project, relPath, `text:${hash(text, 64)}`, cmds);
    const done = cached(cacheFile);
    return done ? { done } : { target, text, cacheFile };
  }
  const blob = git(root, ["rev-parse", "--verify", "-q", `${ref}:${relPath}`])?.trim();
  if (!blob) return { done: EMPTY };
  const cacheFile = cacheFileOf(project, relPath, blob, cmds);
  const done = cached(cacheFile);
  if (done) return { done };
  const text = git(root, ["cat-file", "blob", blob]) ?? "";
  const tmp = mkdtempSync(join(tmpdir(), "shark-health-base-"));
  const target = join(tmp, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  return { target, text, tmp, cacheFile };
}

/** Whether a log has the result of a complexity command, also one that found no function. */
const isMeasured = (log) => log.runs.some((run) => run?.properties?.sharkFunctions);

function finishSide(project, relPath, side, run) {
  const { root } = project;
  const remap = [[side.target, relPath]];
  const read = (f) => (f === relPath ? side.text : existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : null);
  const functions = functionKeys(functionsOf(run.log, { root, remap }).filter((f) => f.file === relPath), read(relPath) ?? "");
  const findings = fingerprint(
    flatten(run.log, { root, remap }).filter((f) => f.tool !== "lizard" && (f.file === relPath || !f.file)),
    read,
    functions,
  );
  const result = { findings, functions, errors: run.errors, failedCmds: run.failedCmds, failed: run.failed, isMeasured: isMeasured(run.log) };
  if (side.cacheFile && !run.failed && !run.errors.length) writeJson(side.cacheFile, result);
  return result;
}

/**
 * Analyzes a file on several sides at once (null = the working copy, or a ref). The sides that need a run run in
 * parallel. Returns one { findings, functions, errors, failed } for each side, with repo paths and fingerprints.
 */
export function analyzeSides(project, relPath, refs, { timeoutMs, cmds } = {}) {
  const sides = refs.map((ref) => prepareSide(project, relPath, ref, cmds));
  const todo = sides.filter((x) => !x.done);
  try {
    const runs = todo.length ? runSides(cmds, todo.map((x) => ({ file: x.target })), { cwd: project.root, timeoutMs, budgets: project.budgets }) : [];
    return sides.map((x) => x.done ?? finishSide(project, relPath, x, runs[todo.indexOf(x)]));
  } finally {
    for (const x of sides) if (x.tmp) rmSync(x.tmp, { recursive: true, force: true });
  }
}

/** Analyzes one file: the working copy, or its content at a ref. */
export function analyzeFile(project, relPath, { ref = null, timeoutMs, cmds } = {}) {
  return analyzeSides(project, relPath, [ref], { timeoutMs, cmds })[0];
}

// ---------------------------------------------------------------- delta

/**
 * The new findings of one file: security and arch findings whose fingerprint is not old, and complexity findings
 * for functions that are new and over budget, or over budget and worse than before.
 */
export function delta(current, base, baseline, budgets, relPath) {
  const allowed = new Set((baseline.allow ?? []).map((a) => a.id));
  const committed = baseline.files?.[relPath] ?? {};
  const oldFps = new Set([...base.findings.map((f) => f.fp), ...Object.keys(committed.findings ?? {})]);
  const out = current.findings.filter((f) => !oldFps.has(f.fp) && !allowed.has(f.fp));
  const before = functionsBefore(base, committed);
  for (const fn of current.functions) {
    const old = before.get(fn.key);
    for (const c of complexityChecks(fn, old, budgets).filter((x) => isReported(x, old))) {
      const fp = hash(`${c.rule}|${fn.key}|${c.value}`, 12);
      if (!allowed.has(fp)) out.push(complexityFinding(fn, old, c, { fp, relPath, blocks: isBlocking(fn, budgets) }));
    }
  }
  return out;
}

/** The functions before the change: the base side, then the committed baseline for keys the base lacks. */
function functionsBefore(base, committed) {
  const before = new Map(base.functions.map((f) => [f.key, f]));
  for (const [k, v] of Object.entries(committed.functions ?? {})) if (!before.has(k)) before.set(k, v);
  return before;
}

/** One check for each complexity metric of a function: over its budget, and worse than before. */
function complexityChecks(fn, old, budgets) {
  return metricsOf(fn, budgets).map((m) => ({
    ...m,
    prev: old?.[m.field],
    worse: old && (m.rule === "cx-ccn" ? isWorse(fn, old, budgets) : m.value > old[m.field]),
  }));
}

/** A new function over budget, or an old one that got worse (complexity: worse above `ccn.no_increase_over`). */
function isReported(c, old) {
  if (!c.over && !(c.rule === "cx-ccn" && c.worse)) return false;
  return !old || Boolean(c.worse);
}

function complexityFinding(fn, old, c, { fp, relPath, blocks }) {
  const change = old ? `${c.prev} -> ${c.value}` : `${c.value}`;
  return {
    tool: "lizard",
    ruleId: c.rule,
    level: c.rule === "cx-ccn" && blocks ? "error" : "warning",
    file: relPath,
    line: fn.start,
    message: `\`${fn.name}\` ${c.rule.slice(3)} ${change} (budget ${c.budget}).`,
    help: "Fix: see complexity-playbook.md (guard clauses, extract function, table-driven rules).",
    fp,
    fn: fn.name,
  };
}

// ---------------------------------------------------------------- digest

function splitFix(f) {
  const m = f.message.match(/^([\s\S]*?)\s*Fix:\s*([\s\S]*)$/);
  if (m) return { msg: m[1], fix: `Fix: ${m[2]}` };
  return { msg: f.message, fix: /Fix:/.test(f.help) ? f.help.slice(f.help.indexOf("Fix:")) : f.help ? `Fix: ${f.help}` : "" };
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/** Severity first, then distance from the edited line. */
export function sortFindings(findings, near = []) {
  const dist = (f) => (near.length ? Math.min(...near.map((n) => Math.abs((f.line || 0) - n))) : 0);
  return [...findings].sort((a, b) => LEVELS[b.level] - LEVELS[a.level] || dist(a) - dist(b) || a.file.localeCompare(b.file) || a.line - b.line);
}

/** The digest text (at most `max` findings and 1,500 characters), or "" when there is nothing new. */
export function digest(findings, { scope, budgets = DEFAULT_BUDGETS, notVerified = [], near = [] } = {}) {
  if (!findings.length && !notVerified.length) return "";
  const max = Number(budgets["digest.max_findings"]) || 5;
  const sorted = sortFindings(findings, near);
  const head = `code-health: ${findings.length} new in ${scope} (budget: ccn ${budgets["ccn.warn"]})`;
  const tail = (shown) => `+${findings.length - shown} more. Not verified: ${notVerified.length ? notVerified.join("; ") : "none"}.`;
  const items = [];
  let text = head;
  for (const f of sorted.slice(0, max)) {
    const { msg, fix } = splitFix(f);
    const where = scope.includes(",") || scope === "the diff" ? `${f.file}:${f.line}` : `L${f.line}`;
    const lvl = f.level === "error" ? "ERROR" : "WARN ";
    let item = `${items.length + 1}. ${lvl} ${displayRule(f.ruleId)}  ${where}  ${clip(msg, MESSAGE_CHARS)}`;
    if (fix) item += `\n   ${clip(fix, MESSAGE_CHARS)}`;
    item += `\n   id: ${f.fp}`;
    const next = `${text}\n${item}`;
    if (next.length + tail(items.length + 1).length + 1 > DIGEST_CHARS) break;
    items.push(item);
    text = next;
  }
  return `${text}\n${tail(items.length)}`;
}

// ---------------------------------------------------------------- commands

function changedFiles(project, base) {
  const { root } = project;
  const tracked = listed(project, ["diff", "--name-only", "--no-renames", "-z", base]);
  const untracked = listed(project, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const files = [...new Set([...tracked, ...untracked])].filter((p) => isSource(p) && existsSync(join(root, p)));
  return withoutGenerated(root, files);
}

/** Saves the findings of the last review; with `file`, only the findings of that file are replaced. */
function saveLast(project, findings, file = null) {
  try {
    const path = join(cacheDir(project), "last-health.sarif");
    const kept = file && existsSync(path) ? flatten(JSON.parse(readFileSync(path, "utf8")), { root: project.root }).filter((f) => f.file !== file) : [];
    writeJson(path, toSarif([...kept, ...findings]));
  } catch {
    /* best effort */
  }
}

export function cmdFile(project, relPath, { base = "HEAD", near = [], timeoutMs = 8000 } = {}) {
  const cmds = project.commands["analyze:file"];
  if (!cmds) return { code: EXIT.MISSING, findings: [], notVerified: ["analyze:file row missing"], text: "" };
  const [cur, old] = analyzeSides(project, relPath, [null, base], { cmds, timeoutMs });
  if (cur.failed) return { code: EXIT.ANALYZER, findings: [], notVerified: cur.errors, text: "" };
  const baseline = loadBaseline(project.root);
  const notVerified = [...cur.errors, ...(old.failed || old.errors.length ? ["base version not analyzed"] : [])];
  const findings = old.failed ? delta(cur, { findings: [], functions: [] }, baseline, project.budgets, relPath) : delta(cur, old, baseline, project.budgets, relPath);
  saveLast(project, findings, relPath);
  const text = findings.length ? digest(findings, { scope: relPath, budgets: project.budgets, notVerified, near }) : "";
  return { code: findings.length ? EXIT.NEW : EXIT.CLEAN, findings, notVerified, text };
}

const ARCH_MISSING = "arch:check missing";

/** The commit of a base ref, or null when it is not a commit. `HEAD` of a repository without a commit stays "HEAD". */
function commitOf(project, base) {
  const sha = git(project.root, ["rev-parse", "--verify", "-q", `${base}^{commit}`])?.trim();
  return sha || (base === "HEAD" ? base : null);
}

const badBase = (base) => ({ code: EXIT.USAGE, findings: [], notVerified: [`the base ${base} is not a commit`], text: `code-health: the base ${base} is not a commit: nothing was reviewed.` });

const textOf = (project) => (f) => (existsSync(join(project.root, f)) ? readFileSync(join(project.root, f), "utf8") : null);
const NOTHING = { findings: [], functions: [] };

/** The findings of the `analyze:diff` row. */
function addDiffRow({ project, base, files, fileCmds, diffCmds, baseline }, acc) {
  const run = runRow(diffCmds, { base }, { cwd: project.root, budgets: project.budgets });
  if (run.failed) acc.crashed++;
  acc.notVerified.push(...run.errors);
  const fns = functionKeys(functionsOf(run.log, { root: project.root }), textOf(project));
  const flat = flatten(run.log, { root: project.root }).filter((f) => f.tool !== "lizard");
  fingerprint(flat, textOf(project), fns);
  for (const f of new Set([...files, ...flat.map((x) => x.file)])) {
    const cur = { findings: flat.filter((x) => x.file === f), functions: fns.filter((x) => x.file === f) };
    const old = fileCmds ? analyzeFile(project, f, { ref: base, cmds: fileCmds }) : NOTHING;
    acc.all.push(...delta(cur, old, baseline, project.budgets, f));
  }
}

/** The findings of the `analyze:file` row for one file. A file that one analyzer did not check is never clean. */
function addFileRow({ project, base, fileCmds, baseline }, f, acc) {
  const cur = analyzeFile(project, f, { cmds: fileCmds });
  if (cur.errors.length) acc.notVerified.push(`${f}: ${cur.errors.join(", ")}`);
  if (cur.failed) {
    acc.crashed++;
    return;
  }
  const old = analyzeFile(project, f, { ref: base, cmds: fileCmds });
  acc.all.push(...delta(cur, old, baseline, project.budgets, f));
}

/** The findings of the `arch:check` row in the changed files. */
function addArchRow({ project, files, baseline }, acc) {
  const arch = project.commands["arch:check"];
  if (!arch) {
    acc.notVerified.push(ARCH_MISSING);
    return;
  }
  const run = runRow(arch, {}, { cwd: project.root, budgets: project.budgets });
  acc.notVerified.push(...run.errors);
  const flat = fingerprint(flatten(run.log, { root: project.root }).filter((f) => files.includes(f.file)), textOf(project));
  for (const f of files) acc.all.push(...delta({ findings: flat.filter((x) => x.file === f), functions: [] }, NOTHING, baseline, project.budgets, f));
}

/** The files of a diff run: `only` when the review names them, else each file changed since `base`. */
const filesToReview = (project, base, only) => only ?? changedFiles(project, base);

export function cmdDiff(project, { base = "HEAD", only } = {}) {
  if (!commitOf(project, base)) return badBase(base);
  const fileCmds = project.commands["analyze:file"];
  const diffCmds = project.commands["analyze:diff"];
  if (!fileCmds && !diffCmds) return { code: EXIT.MISSING, findings: [], notVerified: ["analyze:file and analyze:diff rows missing"], text: "" };
  const files = filesToReview(project, base, only);
  const acc = { all: [], notVerified: [], crashed: 0 };
  const ctx = { project, base, files, fileCmds, diffCmds, baseline: loadBaseline(project.root) };
  if (diffCmds) addDiffRow(ctx, acc);
  else for (const f of files) addFileRow(ctx, f, acc);
  addArchRow(ctx, acc);
  const { all, notVerified, crashed } = acc;
  if (crashed && !all.length && crashed === (diffCmds ? 1 : files.length)) return { code: EXIT.ANALYZER, findings: [], notVerified, text: "" };
  saveLast(project, all);
  const text = digest(all, { scope: "the diff", budgets: project.budgets, notVerified });
  return { code: all.length ? EXIT.NEW : EXIT.CLEAN, findings: all, notVerified, text, files };
}

// ---------------------------------------------------------------- review (stale or not)

const reviewedFile = (project) => join(cacheDir(project), "reviewed.json");

/** A fingerprint of everything but the files that a review's result depends on. */
function reviewInputs(project) {
  const rows = ["analyze:file", "analyze:diff", "arch:check"].flatMap((key) => project.commands[key] ?? []);
  const accepted = loadBaseline(project.root).allow.map((a) => a.id).sort();
  return hash(JSON.stringify([rows, project.budgets, analysisInputs(project.root, rows, project).stamp, accepted]));
}

/** Appends one line to `.git/shark-health/events.log`: what the review or its hook did (never in a diff). */
export function logEvent(project, entry) {
  if (!project.gitDir) return;
  try {
    mkdirSync(cacheDir(project), { recursive: true });
    appendFileSync(join(cacheDir(project), "events.log"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    /* best effort */
  }
}

/** True when the project has a row that reviews files. */
export const hasReviewRow = (project) => Boolean(project.commands["analyze:file"] ?? project.commands["analyze:diff"]);

/**
 * Whether a review against `old` stands for a file at `commit`: the same commit, an ancestor of it (that review saw
 * more), or a commit where the file has the same content as at `commit` (no commit between the two changed it).
 */
function coversOf(project, commit) {
  const known = new Map();
  const isOlder = (old) => {
    if (!known.has(old)) known.set(old, old === commit || git(project.root, ["merge-base", "--is-ancestor", old, commit]) !== null);
    return known.get(old);
  };
  return (old, file) => isOlder(old) || git(project.root, ["diff", "--quiet", commit, old, "--", file]) !== null;
}

/**
 * What is stale against `base`, without an analyzer run: the changed files that were not reviewed since their last
 * edit, and the findings of the reviewed ones that are still there.
 */
export function reviewStatus(project, base = "HEAD") {
  const commit = commitOf(project, base);
  if (!commit) return badBase(base);
  const files = changedFiles(project, commit);
  const inputs = reviewInputs(project);
  const { stale, findings, reasons } = reviewState(readReviewed(reviewedFile(project)), signatures(project.root, files, inputs), coversOf(project, commit), inputs);
  const text = `code-health: ${stale.length} of ${files.length} changed files not reviewed since their last edit; ${findings.length} open findings.`;
  return { code: findings.length ? EXIT.NEW : EXIT.CLEAN, findings, notVerified: [], files, review: { base: commit, stale, reasons }, text };
}

/**
 * The base of a review scope: `commit` is HEAD, `session` is the base that the Stop hook recorded, `push` is the
 * merge-base with the upstream (else `pushFallback`). Any other word is a base itself.
 */
function scopeBase(scope, { sessionBase, pushFallback }, root) {
  if (scope === "commit") return "HEAD";
  if (scope === "session") return sessionBase ?? "HEAD";
  if (scope === "push") return (git(root, ["merge-base", "HEAD", "@{upstream}"]) ?? "").trim() || pushFallback || "";
  return scope;
}

/**
 * The one answer about the review of a repository (the owner of the review state; the Stop notice and the commit and
 * push gates only use it). A review counts at each base for a file with the same content and review inputs that no
 * commit after that base changed.
 *
 * @param project - The project of the repository.
 * @param scope - "session", "commit", "push" or a base (a commit or a ref).
 * @param options - `sessionBase` (the base of the session), `pushFallback` (the base of a push without upstream) and
 *   `files` (a function of the base that gives the Set of the files that count).
 * @returns `base` (the commit used, or "" without one), `stale` (the files, with `reasons` by file: `edited` or
 *   `configChanged`), `findings` (the open ones) and `files` (the count of the changed files that count). A base that is not a commit gives `isBadBase: true`.
 */
export function reviewAnswer(project, scope, options = {}) {
  const base = scopeBase(scope, options, project.root);
  const status = base ? reviewStatus(project, base) : null;
  if (!status?.review) return { base: base || "", stale: [], reasons: {}, findings: [], files: 0, isBadBase: Boolean(base) };
  const counted = options.files?.(status.review.base);
  const isIn = (file) => !counted || counted.has(file);
  const stale = status.review.stale.filter(isIn);
  return { base: status.review.base, stale, reasons: Object.fromEntries(stale.map((f) => [f, status.review.reasons[f]])), findings: status.findings.filter((f) => isIn(f.file)), files: status.files.filter(isIn).length, isBadBase: false };
}

/**
 * The one word for a display of a review result: `not-set-up` without rows, then `findings`, `not-verified`,
 * `stale` and `clean`, in this order.
 */
export function reviewVerdict(r) {
  if (r.code === EXIT.MISSING) return "not-set-up";
  if (r.findings?.length) return "findings";
  if (r.notVerified?.length) return "not-verified";
  return r.review?.stale?.length ? "stale" : "clean";
}

/** Runs the review of the changes since `base` and records what it covered. An incomplete run records nothing. */
export function cmdReview(project, { base = "HEAD", status = false } = {}) {
  const result = reviewResult(project, base, status);
  return { ...result, status: reviewVerdict(result) };
}

function reviewResult(project, base, status) {
  if (!hasReviewRow(project)) return cmdDiff(project, { base });
  if (status) return reviewStatus(project, base);
  const commit = commitOf(project, base);
  return commit ? runReview(project, commit) : badBase(base);
}

function reviewKind(r, isComplete) {
  if (r.findings.length) return "digest";
  return isComplete ? "clean" : "not-verified";
}

/** What the model does with the result of a review: the review ends the work, so its output says the next step. */
const NEXT_STEP = {
  digest: `\n\nFix each finding, or accept it on purpose with \`node "${fileURLToPath(import.meta.url)}" baseline allow <id> --reason "<why>"\`. If the user gave this exact code, do not change it: name the open finding in your report and ask. Then finish, and name each accepted finding in your report.`,
  "not-verified": '\n\nWrite "code-health: not verified (<reason>)" in your report, in these words, then finish.',
  clean: "",
};

/**
 * Splits the changed files of a review into the ones to analyze (stale, or recorded against another base) and the open
 * findings to carry forward. A finding is new against its own base: one that an older base recorded may be old against
 * this base, so that file is analyzed again. An `analyze:diff` row reads the whole diff in one run, so with it a stale
 * file makes every changed file analyzed again.
 */
function reviewPlan(project, commit, before, inputs) {
  const reviewed = readReviewed(reviewedFile(project));
  const state = reviewState(reviewed, before, coversOf(project, commit), inputs);
  const changed = Object.keys(before);
  const otherBase = changed.filter((f) => !state.stale.includes(f) && reviewed[f].base !== commit);
  const analyzed = project.commands["analyze:diff"] && state.stale.length ? changed : [...state.stale, ...otherBase];
  return { analyzed, carried: state.findings.filter((f) => !analyzed.includes(f.file)) };
}

/** Reviews the changes since `commit`: analyzes the files of `reviewPlan` and reports them with the carried findings. */
function runReview(project, commit) {
  const t0 = Date.now();
  const inputs = reviewInputs(project);
  const before = signatures(project.root, changedFiles(project, commit), inputs);
  const changed = Object.keys(before);
  const { analyzed, carried } = reviewPlan(project, commit, before, inputs);
  const r = analyzed.length ? cmdDiff(project, { base: commit, only: analyzed }) : { code: EXIT.CLEAN, findings: [], notVerified: [], text: "" };
  const isComplete = [EXIT.CLEAN, EXIT.NEW].includes(r.code) && r.notVerified.every((x) => x === ARCH_MISSING);
  const findings = [...r.findings, ...carried];
  if (isComplete) recordReviewed(reviewedFile(project), { before: Object.fromEntries(analyzed.map((f) => [f, before[f]])), after: signatures(project.root, analyzed, inputs), base: commit, findings: r.findings, covers: coversOf(project, commit), inputs });
  if (isComplete) saveLast(project, findings);
  const kind = reviewKind({ findings }, isComplete);
  const digestText = digest(findings, { scope: "the diff", budgets: project.budgets, notVerified: r.notVerified });
  logEvent(project, { event: "review", kind, files: changed, analyzed, ms: Date.now() - t0, ...(digestText ? { text: digestText } : {}) });
  const result = isComplete ? `no new findings in ${changed.length} changed files (${analyzed.length} analyzed)` : `not verified: ${r.notVerified.join("; ")}`;
  return { ...r, findings, code: findings.length && isComplete ? EXIT.NEW : r.code, text: (digestText || `code-health: ${result}.`) + NEXT_STEP[kind], files: changed, analyzed, review: reviewStatus(project, commit).review };
}

function trackedSources(project) {
  return withoutGenerated(project.root, listed(project, ["ls-files", "-z"]).filter(isSource));
}

/**
 * Gives the nested working tree of each file: the nearest folder below the root that holds its own `.git`, such as a
 * lane worktree or a nested repository. Its files are not code of this project.
 *
 * @param {string} root The project root.
 * @param {string[]} files Paths relative to the root.
 * @returns {Map<string, string>} Each file in a nested working tree, with the folder of that tree.
 * @example nestedTrees("/r", ["a.py", ".claude/worktrees/w1/a.py"]) // Map { ".claude/worktrees/w1/a.py" => ".claude/worktrees/w1" }
 */
export function nestedTrees(root, files) {
  const known = new Map();
  const treeOf = (dir) => {
    if (dir === "." || dir === "") return null;
    if (!known.has(dir)) known.set(dir, existsSync(join(root, dir, ".git")) ? dir : treeOf(dirname(dir)));
    return known.get(dir);
  };
  const out = new Map();
  for (const file of files) {
    const tree = treeOf(dirname(file));
    if (tree) out.set(file, tree);
  }
  return out;
}

/** The note that the duplicate rate of a scan that read nested working trees is not verified, or null. */
function nestedNote(nested) {
  if (!nested.size) return null;
  const trees = [...new Set(nested.values())];
  const files = nested.size === 1 ? "1 file" : `${nested.size} files`;
  return `duplicate rate not verified: the scan read ${files} in a nested working tree (${trees.slice(0, 3).join(", ")}); exclude it in the analyze:full row (lizard -x)`;
}

/** The result of the full scan, or null without a row. `timeLeft` gives the limit in ms of the next run; undefined is the default. */
function fullFindings(project, timeLeft = () => undefined) {
  const full = project.commands["analyze:full"];
  const read = (f) => (existsSync(join(project.root, f)) ? readFileSync(join(project.root, f), "utf8") : null);
  if (full) {
    const run = runRow(full, {}, { cwd: project.root, budgets: project.budgets, timeoutMs: timeLeft() });
    const fns = functionKeys(functionsOf(run.log, { root: project.root }), read);
    const flat = fingerprint(flatten(run.log, { root: project.root }), read, fns);
    const files = [...new Set([...flat, ...fns].map((x) => x.file))];
    const marked = generatedPaths(project.root, files);
    const nested = nestedTrees(project.root, files);
    const kept = (x) => !marked.has(x.file) && !nested.has(x.file);
    const note = nestedNote(nested);
    return { findings: flat.filter(kept), functions: fns.filter(kept), errors: run.errors, notes: note ? [note] : [], failedCmds: run.failedCmds, duplicateRate: note ? null : run.duplicateRate, failed: run.failed, isMeasured: isMeasured(run.log) };
  }
  const cmds = project.commands["analyze:file"];
  if (!cmds) return null;
  const files = trackedSources(project);
  const out = { findings: [], functions: [], errors: [], failedCmds: [], failed: false, isMeasured: files.length === 0 && cmds.some((c) => checksOf(c).complexity) };
  for (const f of files) {
    const r = analyzeFile(project, f, { cmds, timeoutMs: timeLeft() });
    out.isMeasured ||= r.isMeasured;
    out.findings.push(...r.findings);
    out.functions.push(...r.functions);
    out.errors.push(...r.errors.map((e) => `${f}: ${e}`));
    out.failedCmds.push(...(r.failedCmds ?? []));
  }
  return out;
}

export function cmdBaselineRecord(project) {
  const res = fullFindings(project);
  if (!res) return { code: EXIT.MISSING, text: "code-health: analyze:full and analyze:file rows missing; no baseline recorded." };
  if (res.failed) return { code: EXIT.ANALYZER, text: `code-health: analyzer failed: ${res.errors.join("; ")}` };
  const old = loadBaseline(project.root);
  const files = {};
  for (const f of res.findings.filter((x) => x.tool !== "lizard")) {
    files[f.file] ??= { findings: {}, functions: {} };
    files[f.file].findings[f.fp] = { ruleId: f.ruleId, line: f.line, level: f.level };
  }
  for (const fn of res.functions) {
    files[fn.file] ??= { findings: {}, functions: {} };
    files[fn.file].functions[fn.key] = { ccn: fn.ccn, nloc: fn.nloc, params: fn.params };
  }
  const p = baselinePath(project.root);
  const committedAllow = existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")).allow ?? []) : old.allow;
  writeJson(p, { version: 1, ref: git(project.root, ["rev-parse", "HEAD"])?.trim() ?? null, files, allow: committedAllow });
  const n = res.findings.filter((x) => x.tool !== "lizard").length;
  return { code: EXIT.CLEAN, text: `code-health: baseline recorded: ${n} findings, ${res.functions.length} functions in ${Object.keys(files).length} files.${res.errors.length ? ` Not verified: ${res.errors.join("; ")}.` : ""}` };
}

export function cmdBaselineCompare(project, { base = "HEAD" } = {}) {
  const r = cmdDiff(project, { base });
  if (r.code > 1) return r;
  const fixed = [];
  for (const f of r.files ?? []) {
    const cmds = project.commands["analyze:file"];
    if (!cmds) break;
    const cur = analyzeFile(project, f, { cmds });
    const old = analyzeFile(project, f, { ref: base, cmds });
    const now = new Set(cur.findings.map((x) => x.fp));
    fixed.push(...old.findings.filter((x) => !now.has(x.fp)).map((x) => `${displayRule(x.ruleId)} ${f}:${x.line}`));
  }
  const worse = r.findings.filter((f) => /->/.test(f.message));
  const added = r.findings.filter((f) => !/->/.test(f.message));
  const lines = [
    `code-health compare against ${base}: ${added.length} new, ${worse.length} worsened, ${fixed.length} fixed.`,
    ...added.map((f) => `new: ${displayRule(f.ruleId)} ${f.file}:${f.line} ${clip(f.message, MESSAGE_CHARS)} (id ${f.fp})`),
    ...worse.map((f) => `worsened: ${displayRule(f.ruleId)} ${f.file}:${f.line} ${clip(f.message, MESSAGE_CHARS)} (id ${f.fp})`),
    ...fixed.map((s) => `fixed: ${s}`),
    `Not verified: ${r.notVerified.length ? r.notVerified.join("; ") : "none"}.`,
  ];
  return { code: r.findings.length ? EXIT.NEW : EXIT.CLEAN, text: lines.join("\n") };
}

export function cmdBaselineAllow(project, id, { reason, lane } = {}) {
  if (!id || !/^[0-9a-f]{12}$/.test(id)) return { code: EXIT.USAGE, text: "code-health: give the 12-character finding id from the digest." };
  if (!reason || !reason.trim()) return { code: EXIT.USAGE, text: "code-health: --reason is required: say why this finding is accepted." };
  const entry = { id, reason: reason.trim(), at: new Date().toISOString(), ...(lane ? { lane } : {}) };
  const p = lane ? join(project.root, ".shark", "health-allow", `${lane.replace(/[^\w.-]/g, "_")}.json`) : baselinePath(project.root);
  const doc = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : lane ? { allow: [] } : { version: 1, files: {}, allow: [] };
  doc.allow = [...(doc.allow ?? []).filter((a) => a.id !== id), entry];
  writeJson(p, doc);
  return { code: EXIT.CLEAN, text: `code-health: allowed ${id} (${lane ? `lane ${lane}` : "baseline"}): ${entry.reason}` };
}

export function cmdBaselineFold(project) {
  const dir = join(project.root, ".shark", "health-allow");
  const p = baselinePath(project.root);
  const doc = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : { version: 1, files: {}, allow: [] };
  const folded = [];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const lane = JSON.parse(readFileSync(join(dir, name), "utf8"));
      for (const a of lane.allow ?? []) {
        doc.allow = [...(doc.allow ?? []).filter((x) => x.id !== a.id), a];
        folded.push(`${a.id} (${a.lane ?? name.replace(/\.json$/, "")}): ${a.reason}`);
      }
      unlinkSync(join(dir, name));
    }
  }
  writeJson(p, doc);
  return { code: EXIT.CLEAN, text: folded.length ? `code-health: folded ${folded.length} allow entries:\n${folded.join("\n")}` : "code-health: no lane allow entries." };
}

const RULES_DIR = fileURLToPath(new URL("../rules/", import.meta.url));

/** Copies the starter rules for the languages of the project to .shark/rules/. A file that exists stays as it is. */
export function cmdRulesAdd(project) {
  const want = new Set();
  for (const f of trackedSources(project)) {
    if (starterRule(f)) want.add(starterRule(f));
  }
  if (!want.size) return { code: EXIT.CLEAN, text: "code-health: no starter rules for the languages of this project. Write rules with references/rule-authoring.md." };
  const dir = join(project.root, ".shark", "rules");
  const added = [];
  const kept = [];
  for (const file of [...want].sort()) {
    const dest = join(dir, file);
    if (existsSync(dest)) {
      kept.push(file);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(dest, readFileSync(join(RULES_DIR, file), "utf8"));
    added.push(file);
  }
  return { code: EXIT.CLEAN, text: `code-health: rules in .shark/rules/: added: ${added.join(", ") || "none"}; kept: ${kept.join(", ") || "none"}.` };
}

export function cmdSarif(project, { out, only } = {}) {
  if (!out) return { code: EXIT.USAGE, text: "code-health: sarif needs --out <file>." };
  const res = fullFindings(project);
  if (!res) return { code: EXIT.MISSING, text: "code-health: analyze:full and analyze:file rows missing." };
  if (res.failed) return { code: EXIT.ANALYZER, text: `code-health: analyzer failed: ${res.errors.join("; ")}` };
  const keep = only ? new Set(only.split(",").map((s) => s.trim())) : null;
  const cx = res.functions.flatMap((fn) => delta({ findings: [], functions: [fn] }, { findings: [], functions: [] }, { allow: [] }, project.budgets, fn.file));
  const findings = [...res.findings.filter((f) => f.tool !== "lizard"), ...cx].filter((f) => !keep || keep.has(category(f)));
  writeJson(resolve(out), toSarif(findings));
  return { code: EXIT.CLEAN, text: `code-health: wrote ${findings.length} results to ${out}.` };
}

export function cmdArch(project) {
  const arch = project.commands["arch:check"];
  if (!arch) return { code: EXIT.MISSING, text: "code-health: arch:check row missing." };
  const run = runRow(arch, {}, { cwd: project.root, budgets: project.budgets });
  if (run.failed) return { code: EXIT.ANALYZER, text: `code-health: arch:check failed: ${run.errors.join("; ")}` };
  const read = (f) => (existsSync(join(project.root, f)) ? readFileSync(join(project.root, f), "utf8") : null);
  const findings = fingerprint(flatten(run.log, { root: project.root }), read);
  const baseline = loadBaseline(project.root);
  const files = [...new Set(findings.map((f) => f.file))];
  const fresh = files.flatMap((f) => delta({ findings: findings.filter((x) => x.file === f), functions: [] }, { findings: [], functions: [] }, baseline, project.budgets, f));
  return { code: fresh.length ? EXIT.NEW : EXIT.CLEAN, findings: fresh, text: digest(fresh, { scope: "the repository", budgets: project.budgets, notVerified: run.errors }) };
}

// ---------------------------------------------------------------- grade

/** The handoff file's path (`## Docs layout`, else HANDOFF.md), relative to the root. */
function handoffPath(project) {
  const row = (sectionOf(project.text, "Docs layout") ?? "").split("\n").find((l) => /^\|\s*Handoff/i.test(l));
  return row ? /`<?([^`>]+)>?`/.exec(row)?.[1]?.trim() || "HANDOFF.md" : "HANDOFF.md";
}

const LIST_ITEM = /^( {0,3})([-*+]|\d+[.)])([ \t]+)([^]*)$/;
const CODE_INDENT = 4; // a line with this indent, or a text this far from its mark, is code

/** The top-level items of a section, without their marks: the list lines that start left of the text of the item before. */
function listItems(text) {
  const items = [];
  let textColumn = CODE_INDENT;
  for (const line of (text ?? "").split(/\r?\n/)) {
    const [, indent, mark, gap, item] = LIST_ITEM.exec(line) ?? [];
    if (item === undefined || indent.length >= textColumn) continue;
    textColumn = indent.length + mark.length + (gap.length > CODE_INDENT ? 1 : gap.length);
    items.push(item.replace(/\*\*/g, "").replace(/`/g, "").trim());
  }
  return items;
}

/** The open items of the task store by list, or null when it has no items (D-20261202-e9eb). */
function storeItems(root) {
  const { tasks } = readTasks(root);
  if (!tasks.length) return null;
  const entries = (list) => openTasks(tasks, list).map((t) => ({ id: t.id, text: taskText(t), started: t.started !== undefined }));
  const items = { next: entries("next"), queue: entries("queue"), backlog: entries("backlog") };
  const texts = (list) => items[list].map((t) => t.text);
  return { next: texts("next"), queued: texts("queue"), backlog: texts("backlog"), items };
}

/**
 * The Next items, Queue size and items, and Backlog items: of the task store when it has items, else of the handoff
 * file; null without both. The side pane reads these. A store also gives `items`: each open item as { id, text, started }.
 */
export function handoffFacts(project) {
  const path = handoffPath(project);
  const p = join(project.root, path);
  const store = storeItems(project.root);
  if (store) return { path: existsSync(p) ? path : TASKS_STORE, next: store.next, queue: store.queued.length, queued: store.queued, backlog: store.backlog, items: store.items };
  if (!existsSync(p)) return null;
  const text = readFileSync(p, "utf8");
  const queued = listItems(sectionOf(text, "Queue"));
  return { path, next: listItems(sectionOf(text, "Next")), queue: queued.length, queued, backlog: listItems(sectionOf(text, "Backlog")) };
}

/** `handoff`: the facts above as JSON, and the ship answer, so no other reader parses the handoff file again. */
export function cmdHandoff(project) {
  const handoff = handoffFacts(project);
  const ship = shipAnswer(project);
  return { code: EXIT.CLEAN, handoff, ship, text: handoff ? `${handoff.path}: ${handoff.next.length} next, ${handoff.queue} queued` : "no handoff file" };
}

// ---------------------------------------------------------------- ship status

const MAIN_REFS = ["origin/main", "main"];
const VERSION_TAG = ["--match", "v[0-9]*"];
/** The result of the last product bench run (bench/record.mjs): { code, passed, ranAt, cases }. */
export const BENCH_RESULT = ".shark/bench/result.json";
const SHIP_CHECK_MS = 120_000;

const mainRefOf = (project) => MAIN_REFS.find((ref) => git(project.root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`])) ?? null;

/**
 * The last bench run on the source code as it is now (the product bench, D-20261203-ba14): `passed`, and `failed`, the
 * count of its cases that did not pass, or null when no run tested this code. The result names the source
 * fingerprint, not a commit: a commit of the result file changes no source (T-20261203-7f07). A result with `skip`, a
 * pattern of test files, leaves those files out of the fingerprint (D-20261205-dd5f).
 */
function benchOf(project) {
  try {
    const r = JSON.parse(readFileSync(join(project.root, BENCH_RESULT), "utf8"));
    const skip = typeof r.skip === "string" ? new RegExp(r.skip) : null;
    if (r.code !== sourceFingerprint(project, skip)) return { passed: false, failed: null };
    if (r.passed === true) return { passed: true, failed: null };
    const failed = (r.cases ?? []).filter((c) => !c.passed).length + (r.missing ?? []).length;
    return { passed: false, failed };
  } catch {
    return { passed: false, failed: null };
  }
}

/** The quality dimension of the last grade: { score, grade }, or null without a grade. */
function qualityOf(project) {
  const dimension = gradeAnswer(project).grade?.dimensions?.find((d) => d.name === "quality");
  return dimension ? { score: dimension.score, grade: dimension.grade } : null;
}

/** The open Todo and Backlog items that block the release or that no one judged (D-20261203-e2ee), with the judgement that counts. */
function missingItems(tasks) {
  const items = [...openTasks(tasks, "next"), ...openTasks(tasks, "backlog")];
  return items.filter((t) => releaseOf(t) !== "later").map((t) => {
    const by = t.judged?.owner ? "owner" : t.judged?.model ? "model" : null;
    return { id: t.id, title: t.title, release: releaseOf(t), ...(by ? { by, reason: t.judged[by].reason } : {}) };
  });
}

/** The exit code of the project's `ship:check` row, or undefined without one. */
function shipCheck(project) {
  const cmds = project.commands["ship:check"];
  if (!cmds) return undefined;
  const r = spawnSync("sh", ["-c", cmds.join(" && ")], { cwd: project.root, stdio: "ignore", timeout: SHIP_CHECK_MS });
  return { exit: r.status ?? 1 };
}

/** The facts of the ship table, from the other owners and git. */
function shipFacts(project, main) {
  const check = shipCheck(project);
  if (check) return { check };
  const { tasks } = readTasks(project.root);
  const items = missingItems(tasks);
  const bench = benchOf(project);
  return {
    quality: qualityOf(project),
    defects: openTasks(tasks, "queue").length,
    missing: items.filter((t) => t.release === "blocks").length,
    unjudged: items.filter((t) => t.release === null).length,
    items,
    benchPassed: bench.passed,
    benchFailed: bench.failed,
    mainTagged: git(project.root, ["describe", "--tags", "--exact-match", ...VERSION_TAG, main]) !== null,
  };
}

/**
 * The one answer about the release of a repository (T-20261202-5970, D-20261203-8d93): shipped (the version tag on
 * main), and whether the commits after it are shippable or not ready, with the factors of the table in ship.mjs.
 *
 * @param project - The project of the repository.
 * @returns `state` ("shipped", "shippable", "not-ready"), `shipped`, `next`, `factors` and `firstFactor` ({ id, text,
 *   count?, unjudged?, grade? }), `missingItems` (the open items that block or that no one judged, each with the
 *   judgement that counts and its reason), `notVerified`; null outside git, without a main branch, or when the
 *   `ship:check` row is "none". A workspace with `## Repositories` gives `{ state: "multi-repo", repositories }`
 *   (the names): each repository has its own answer.
 */
export function shipAnswer(project) {
  const listed = repositories(project.text, project.root);
  if (listed.length) return { state: "multi-repo", repositories: listed.map((r) => r.name) };
  const main = isShipOff(project) ? null : mainRefOf(project);
  return main === null ? null : releaseAnswer(project, main);
}

/** Whether the project has no ship status: no git, or its `ship:check` row is "none". */
const isShipOff = (project) => !project.gitDir || isNoneRow(`${project.text}\n${project.localText ?? ""}`, "ship:check");

/** The version tag on main, or null, and the full messages of the commits after it. */
function afterMainTag(project, main) {
  const tag = (git(project.root, ["describe", "--tags", "--abbrev=0", ...VERSION_TAG, main]) ?? "").trim() || null;
  const log = git(project.root, ["log", "--format=%B%x00", tag ? `${tag}..HEAD` : "HEAD"]) ?? "";
  return { tag, messages: log.split("\0").map((m) => m.trim()).filter(Boolean) };
}

/** The remote branch that the branch pushes to: its upstream, else the branch of the same name on the first remote, or null. */
function remoteBranchOf(project) {
  if (git(project.root, ["rev-parse", "--verify", "-q", "@{upstream}"]) !== null) return "@{upstream}";
  const remote = (git(project.root, ["remote"]) ?? "").split("\n")[0].trim();
  const branch = (git(project.root, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim();
  if (!remote || !branch || branch === "HEAD") return null;
  return git(project.root, ["rev-parse", "--verify", "-q", `${remote}/${branch}`]) !== null ? `${remote}/${branch}` : null;
}

/**
 * The commits that the remote branch lacks (`ahead`) and that the branch lacks (`behind`). In a repository with a
 * remote, a branch that is not on it has pushed nothing: each commit after the main tag is ahead. A repository with
 * no remote has nothing to sync.
 */
function syncOf(project, commits) {
  const remote = remoteBranchOf(project);
  if (remote === null) return { ahead: (git(project.root, ["remote"]) ?? "").trim() ? commits : 0, behind: 0 };
  const [behind, ahead] = (git(project.root, ["rev-list", "--left-right", "--count", `${remote}...HEAD`]) ?? "0 0").trim().split(/\s+/).map(Number);
  return { ahead, behind };
}

/** The ship answer of one repository with a main branch. */
function releaseAnswer(project, main) {
  const { tag, messages } = afterMainTag(project, main);
  const facts = messages.length ? shipFacts(project, main) : {};
  const sync = syncOf(project, messages.length);
  const answer = shipState({ shipped: tag?.replace(/^v/, "") ?? "none", next: nextVersion(tag, messages), commits: messages.length, sync, facts });
  const notVerified = messages.length && facts.quality === null ? ["code quality: no grade"] : [];
  return { ...answer, missingItems: facts.items ?? [], notVerified };
}

/** The state of a ship answer in words, for the text of `ship`. */
function shipWords(ship) {
  if (ship.state === "not-pushed") return `next ${ship.next}: not pushed (${ship.sync.ahead})`;
  if (ship.state === "not-pulled") return `next ${ship.next}: not pulled (${ship.sync.behind})`;
  if (ship.state === "not-ready") return `next ${ship.next}: not ready: ${ship.firstFactor.text}`;
  return ship.state === "shippable" ? `next ${ship.next}: shippable` : "shipped";
}

/** `ship`: the ship answer as JSON. */
export function cmdShip(project) {
  const ship = shipAnswer(project);
  const text = ship === null ? "ship: no main branch, or ship:check is none" : ship.state === "multi-repo" ? `ship: a workspace; run it in each repository (${ship.repositories.join(", ")})` : `shipped ${ship.shipped}; ${shipWords(ship)}`;
  return { code: EXIT.CLEAN, ship, text };
}

/** `project`: the project file's facts as JSON, so the pane has no reader of its own. */
export function cmdProject(project) {
  const listed = repositories(project.text, project.root);
  const gradeRepos = listed.length ? listed : [{ name: basename(project.root), path: project.root }];
  const info = { root: project.root, repositories: listed, gradeRepos, commands: project.commands };
  return { code: EXIT.CLEAN, info, text: `${project.file ?? "no project file"}: ${Object.keys(info.commands).length} commands, ${info.repositories.length} repositories` };
}

const queuedItems = (project) => handoffFacts(project)?.queue ?? null;

// ---------------------------------------------------------------- test runs

/** The NUL-separated lines of a git command. */
const listed = (project, args) => (git(project.root, args) ?? "").split("\0").filter(Boolean);

/** Each file of the index that counts for the tests (test-inputs.mjs, D-20261216-1bbc) with its blob id. */
function stagedBlobs(project) {
  const counts = testInputOf(project.root);
  const blobs = new Map();
  for (const line of listed(project, ["ls-files", "-s", "-z"])) {
    const [meta, path] = line.split("\t");
    if (counts(path)) blobs.set(path, meta.split(" ")[1]);
  }
  return blobs;
}

const fingerprintOf = (blobs) => hash([...blobs].sort().join("\n"), 24);

/** The fingerprint of the source code that the next commit will hold: sourceFingerprint of the index. */
export const stagedFingerprint = (project) => (project.gitDir ? fingerprintOf(stagedBlobs(project)) : null);

/**
 * The tips of the kit that a display shows, from `skills/operator/references/tips.json`: `entries` in the shape of a
 * spinner tip (`id`, `text`, `priority`, `cooldownSessions`, `category`), and `tips`, their texts in the same order.
 */
export function cmdTips() {
  const file = fileURLToPath(new URL("../../operator/references/tips.json", import.meta.url));
  const entries = JSON.parse(readFileSync(file, "utf8"));
  const tips = entries.map((e) => e.text);
  return { code: EXIT.CLEAN, tips, entries, text: tips.join("\n") };
}

/**
 * The absolute paths that a reader of the kit needs: the review hook and the decisions script of the kit, and the
 * test record and the operator markers in the git folder of this work tree.
 */
export function cmdPaths(project) {
  const kit = (...parts) => fileURLToPath(new URL(join("..", "..", "..", ...parts), import.meta.url));
  const paths = {
    reviewHook: kit("hooks", "health-review.mjs"),
    decisionsScript: kit("skills", "handoff", "scripts", "decisions.mjs"),
    testsFile: testRunFile(project),
    operatorDir: operatorDir(project),
  };
  return { code: EXIT.CLEAN, paths, text: Object.entries(paths).map(([k, v]) => `${k}: ${v}`).join("\n") };
}

const testRunFile = (project) => join(cacheDir(project), "tests.json");
const backgroundFile = (project) => join(cacheDir(project), "background.json");

function readBackground(project) {
  try {
    const runs = JSON.parse(readFileSync(backgroundFile(project), "utf8"));
    return Array.isArray(runs) ? runs : [];
  } catch {
    return [];
  }
}

function saveBackground(project, runs) {
  if (runs.length) writeJson(backgroundFile(project), runs);
  else rmSync(backgroundFile(project), { force: true });
}

/** Adds a test run that a command started in the background to the list of the repository, with the code it tests. */
function watchBackground(project, command, cwd, path) {
  saveBackground(project, [...readBackground(project), { command, cwd, path, code: sourceFingerprint(project), at: Date.now() }]);
}

/** Puts a command that went to the background on the watch list when it runs tests and its output file is known. */
function watchIfTests(project, command, cwd, outputPath, runs) {
  if (outputPath && project.gitDir && runs.some(isTestRun)) watchBackground(project, command, cwd, outputPath);
}

/**
 * Records each background test run of a repository whose output file has ended (T-20261203-176c). A run whose code
 * changed while it ran tested no code that is here now, so its result is dropped.
 */
function settleBackground(project) {
  if (!project.gitDir) return;
  const listed = readBackground(project);
  if (!listed.length) return;
  const { ended, waiting } = splitBackground(listed);
  if (waiting.length === listed.length) return;
  saveBackground(project, waiting);
  const code = sourceFingerprint(project);
  for (const run of ended.filter((r) => r.code === code)) recordTestRun(run.cwd, run.command, run.output, { exit: run.exit });
}

/**
 * A fingerprint of the code as it is in the working tree: each file that counts for the tests (test-inputs.mjs) with
 * its blob id. It is the same before and after a commit or a `git add`, and the same when a Markdown file or a file in
 * .shark/ changes. Null outside a git repository. `skip`: a pattern of the paths to leave out, or null for none.
 */
function sourceFingerprint(project, skip = null) {
  if (!project.gitDir) return null;
  const blobs = workingBlobs(project);
  if (skip) for (const path of [...blobs.keys()]) if (skip.test(path)) blobs.delete(path);
  return fingerprintOf(blobs);
}

/** Each file of the working tree that counts for the tests, with its blob id: the index, with the edited and new files as they are now. */
function workingBlobs(project) {
  const list = (args) => listed(project, args);
  const blobs = stagedBlobs(project);
  const edited = [...list(["diff", "--name-only", "-z"]), ...list(["ls-files", "--others", "--exclude-standard", "-z"])].filter(testInputOf(project.root));
  for (const path of new Set(edited)) if (!existsSync(join(project.root, path))) blobs.delete(path);
  const present = [...new Set(edited)].filter((p) => existsSync(join(project.root, p)));
  const ids = present.length ? (git(project.root, ["hash-object", "--stdin-paths"], { input: present.join("\n") }) ?? "").trim().split("\n") : [];
  present.forEach((p, i) => blobs.set(p, ids[i]));
  return blobs;
}

/**
 * The source fingerprint of a project, for a record that must name the code it tested (bench/record.mjs). Null outside git.
 * `skip`: a pattern of the paths to leave out, or null for none.
 */
export const codeFingerprint = (project, skip = null) => sourceFingerprint(project, skip);

const runFields = ({ name, command = name, passed, failed, cut, failing, exit, at, ms, code }) => ({
  command, passed, failed, ...(cut ? { cut } : {}), ...(cut || failing ? { failing } : {}), ...(exit ? { exit } : {}), at, ...(ms === undefined ? {} : { ms }), code,
});

/** The part of a run that the grade shows. A dismissed run is not failing. */
const publicRun = (run) => runFields(isDismissed(run) ? { ...run, failing: false } : run);

function readRecord(project) {
  try {
    return JSON.parse(readFileSync(testRunFile(project), "utf8"));
  } catch {
    return null; // none yet, or a broken file: no test run
  }
}

/** The run of one command that the grade shows: a red one, else the last counted one. */
const shownRun = (runs) => runs.find(isRed) ?? runs.filter(isCounted).at(-1) ?? runs.at(-1);

/** The recorded runs that tested the source code as it is now, each with its key. */
function currentEntries(project, last) {
  const code = sourceFingerprint(project);
  return Object.entries(last?.runs ?? {}).filter(([, run]) => run.code === code);
}

const currentRuns = (project, last) => currentEntries(project, last).map(([, run]) => run);

/**
 * The test state of the source code as it is now: "red" when a run on it failed, "green" when one passed and none
 * failed (a run of a `gate:*` row, in a project that has one), "stale" when none ran since the last edit, "none" when the project has no test row and no recorded run.
 */
export const testState = (project) => testFacts(project).state;

/** How much of the tests ran on the code as it is now: "whole" or "partial" when testState is "green", else null (D-20261201-dfbb). */
export const testCoverage = (project) => testFacts(project).coverage;

/** The test state of the code as it is now: the answer of testAnswer without its run and its verdict. */
export function testFacts(project) {
  const { run: _run, verdict: _verdict, ...facts } = testAnswer(project, "working");
  return facts;
}

const gateKeysOf = (project) => Object.keys(project.commands).filter((key) => key.startsWith("gate:"));

const STAGED_KEPT = 20; // the staged parts that the record keeps
const stagedRunFile = (project) => join(cacheDir(project), "staged-tests.json");

function readStagedRuns(project) {
  try {
    return JSON.parse(readFileSync(stagedRunFile(project), "utf8"));
  } catch {
    return {}; // none yet, or a broken file
  }
}

/** A run of the temporary worktree with its folder relative to the worktree, so that the same text has the same key in each worktree. */
function inWorktree(run, worktree) {
  if (run.dir === null || !(run.dir === worktree || run.dir.startsWith(`${worktree}/`))) return run;
  const dir = relative(worktree, run.dir) || ".";
  return { ...run, dir, key: `${dir}${run.key.slice(run.dir.length)}` };
}

/** A command that failed with no red run in it: each of its runs is red, and has no result of its own when it has no counts. */
const failedRun = (run) => ({ ...run, exit: "failed", failing: true, ...(run.passed === null ? { exitOnly: true } : {}) });

/** The text of the command of a run key. */
const commandOfKey = (key) => key.split("|").slice(1).join("|");

/** The runs of a staged command, with the folder of each relative to the worktree; a failed command that its own fold leaves with no red run makes each run red. */
function stagedRuns(found, { dir, exit }) {
  const own = found.map((run) => inWorktree(run, dir));
  const isFailed = exit !== 0 && ![...foldAll(new Map(), own).runs.values()].some(isRed);
  const at = Date.now();
  return own.map((run) => ({ ...(isFailed ? failedRun(run) : run), at }));
}

/** The entry of a staged part: its state ("green", "red" or "partial"), the coverage or ranNoTest that goes with it, and its runs. */
function stagedEntry(project, runs, { command, at, isLastGreen }) {
  const own = stateOf([...runs.values()], gateKeysOf(project));
  const state = own.state === "stale" ? "partial" : own.state;
  const facts = state === "green" ? { coverage: own.coverage } : reasonsOf(own);
  return { state, ...facts, command, isLastGreen, at, runs: Object.fromEntries(runs) };
}

const foundStaged = (project, { command, output, exit, dir }) => readTestSteps(command, output, testRows(project), dir, exit === 0 ? "ok" : "failed");

/** Whether a staged run passed: its exit is 0 and none of its own test runs is red. Takes the `run` of recordStagedRun. */
export const isStagedRunGreen = (project, run) => run.exit === 0 && !foundStaged(project, run).some(isRed);

/**
 * Records the tests of a staged part that ran alone (skills/commit-blocks verify-staged.mjs). The run folds into the runs
 * of the same staged part, as a run of the working record does (test-record.mjs). Returns "green" (with its `coverage`),
 * "red", or "partial" when no counted run of a gate row is in the part. `run`: { code (stagedFingerprint), command, output, exit, dir }.
 * Null when the command runs no tests and clears no red run.
 */
export function recordStagedRun(project, { code, command, output, exit, dir }) {
  const fresh = stagedRuns(foundStaged(project, { command, output, exit, dir }), { dir, exit });
  const before = new Map(Object.entries(readStagedRuns(project)[code]?.runs ?? {}));
  const { runs, cleared } = foldAll(before, fresh);
  if (!fresh.some(isTestRun) && !cleared.length) return null;
  const isLastGreen = isStagedRunGreen(project, { command, output, exit, dir });
  const entry = stagedEntry(project, runs, { command, at: Date.now(), isLastGreen });
  const kept = Object.entries(readStagedRuns(project)).filter(([old]) => old !== code).slice(1 - STAGED_KEPT);
  writeJson(stagedRunFile(project), Object.fromEntries([...kept, [code, entry]]));
  return entry.state;
}

/** The last verify-staged call on the staged part as it is now: { command, isGreen }, or null. */
export function stagedLastRun(project) {
  const entry = readStagedRuns(project)[stagedFingerprint(project)];
  return entry ? { command: entry.command, isGreen: entry.isLastGreen === true } : null;
}

/** The runs on the staged part as it is now, each with its key. */
const stagedEntries = (project) => Object.entries(readStagedRuns(project)[stagedFingerprint(project)]?.runs ?? {});

const DISMISS_READERS = {
  working: (project) => currentEntries(project, readRecord(project)),
  staged: stagedEntries,
};

/** The runs of a record ("working" or "staged") on the code as it is now, with the id that `tests dismiss` takes. */
const recordedRuns = (project, record) =>
  DISMISS_READERS[record](project).map(([key, run]) => ({ id: hash(key, 12), command: commandOfKey(key), dir: run.dir, record, key, run }));

/** The red runs of a record, each with its command, whether it has no test result (so that it can be dismissed) and whether it is a doubt. */
export const redRuns = (project, record) =>
  recordedRuns(project, record)
    .filter(({ run }) => isRed(run))
    .map(({ id, command, run }) => ({ id, command, canDismiss: isDismissable(run), doubt: isDoubt(run) }));

/** The dismissed runs of the code as it is now and of the staged part: { id, command, reason, at } each. */
export const dismissedRuns = (project) =>
  Object.keys(DISMISS_READERS)
    .flatMap((record) => recordedRuns(project, record))
    .filter(({ run }) => isDismissed(run))
    .map(({ id, command, run }) => ({ id, command, reason: run.dismissed.reason, at: run.dismissed.at }));

/** The command that dismisses a run of a project; `why` is the placeholder of the reason. */
export const dismissCommand = (project, id, why = "why it is no test failure") => `cd "${project.root}" && node "${fileURLToPath(import.meta.url)}" tests dismiss ${id} --reason "<${why}>"`;

function saveDismissal(runs, key, dismissed) {
  const next = new Map(Object.entries(runs));
  next.set(key, { ...next.get(key), dismissed });
  return next;
}

const DISMISS_WRITERS = {
  working(project, key, dismissed) {
    const runs = saveDismissal(readRecord(project).runs, key, dismissed);
    saveRecord(project, shownRun([...runs.values()]), runs);
  },
  staged(project, key, dismissed) {
    const code = stagedFingerprint(project);
    const entries = readStagedRuns(project);
    const runs = saveDismissal(entries[code].runs, key, dismissed);
    writeJson(stagedRunFile(project), { ...entries, [code]: stagedEntry(project, runs, entries[code]) });
  },
};

const REASON_CHARS = 200;

/** What is wrong with the arguments of `tests dismiss`, or null. The reason is printed in the commit gate. */
function dismissUsage(id, reason) {
  if (!/^[0-9a-f]{12}$/.test(id ?? "")) return "give the 12-character run id from the commit gate.";
  if (!reason) return "--reason is required: say why this run is no test failure.";
  if (reason.length > REASON_CHARS || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)) return `--reason is one line of at most ${REASON_CHARS} characters.`;
  return null;
}

/**
 * Marks one red run that has no test result (or a doubt) as no test failure, with a reason. It ends at the next source
 * edit, or when the same step runs again. Exit 1 for a run with a test result, 3 for a run that is not on the code as it is now.
 */
export function cmdTestsDismiss(project, id, options = {}) {
  const reason = (options.reason ?? "").trim();
  const usage = dismissUsage(id, reason);
  if (usage) return { code: EXIT.USAGE, text: `code-health: ${usage}` };
  const found = Object.keys(DISMISS_READERS).flatMap((record) => recordedRuns(project, record)).filter((known) => known.id === id);
  if (!found.length) return { code: EXIT.MISSING, text: `code-health: no run ${id} on the code as it is now.` };
  const target = found.find(({ run }) => isRed(run) && isDismissable(run)) ?? found[0];
  if (!isDismissable(target.run)) return { code: EXIT.NEW, text: `code-health: not dismissed: this run has a test result, or it is not red (\`${target.command}\`).` };
  const { command, dir, record, key } = target;
  const dismissed = { reason, at: new Date().toISOString() };
  DISMISS_WRITERS[record](project, key, dismissed);
  return { code: EXIT.CLEAN, dismissed: { id, command, dir, record, ...dismissed }, text: `code-health: dismissed ${id} (\`${command}\`): ${reason}` };
}

/** The working answer of testAnswer: the state of the code as it is now, with the counted gate run and the reasons. */
function workingAnswer(project) {
  const last = readRecord(project);
  const hasRow = Object.keys(project.commands).some(isTestKey);
  if (!last && !hasRow) return { state: "none", coverage: null, run: null };
  const runs = currentRuns(project, last);
  const facts = stateOf(runs, gateKeysOf(project));
  const run = facts.state === "red" ? runs.find(isRed) : gateRunOf(runs, gateKeysOf(project));
  return { ...facts, run: run ? publicRun(run) : lastTestRun(project) };
}

/** The answer on the staged part alone: the state and the coverage of its entry; an entry without coverage is partial. */
function stagedAnswer(entry) {
  if (entry?.state === "green") return { state: "green", coverage: entry.coverage ?? "partial" };
  if (entry?.state === "red") return { state: "red", coverage: null };
  return { state: "stale", coverage: null, ...reasonsOf(entry ?? {}) };
}

/**
 * The one answer about the tests of a repository (the owner of the test state; the grade and the commit gate only use it).
 * "working": the code as it is now; when no run counts in the working record, a green run of a staged part on the same
 * source code counts (D-20261201-86b1). "staged": the code that the next commit will hold: the working answer when the
 * working folder has exactly that source code, else the answer of a run on the staged part alone.
 *
 * @param project - The project of the repository.
 * @param question - "working" or "staged".
 * @returns `state` ("green", "red", "stale", "none"), `coverage` ("whole", "partial" or null), `run` (the run that stands
 * for the state, or null), `verdict` (what the pane shows), and the reasons of a stale state: `ranNoTest`, `notGate`
 * (D-20261203-60a3), `unread`. A staged answer has `isPart`: true when the staged part is not the working code.
 */
export function testAnswer(project, question = "working") {
  settleBackground(project);
  const working = withStagedProof(project, workingAnswer(project));
  const { state, coverage } = working;
  const run = working.run ?? dismissedStagedRun(project);
  const shown = { ...working, run, verdict: run ? verdictOf(run, state, coverage) : null };
  if (question === "working" || state === "none") return question === "working" ? shown : { ...shown, isPart: false };
  const code = stagedFingerprint(project);
  const own = stagedAnswer(readStagedRuns(project)[code]);
  if (code !== sourceFingerprint(project)) return { ...own, isPart: true };
  return { ...working, isPart: false };
}

/**
 * The working answer, or the green answer of a staged part that ran alone on the same source code, when no run counts
 * in the working record (D-20261201-86b1). A commit makes the staged part the working code, so both answers agree.
 */
function withStagedProof(project, working) {
  if (working.state !== "stale") return working;
  const entry = readStagedRuns(project)[sourceFingerprint(project)];
  const own = stagedAnswer(entry);
  if (own.state !== "green") return working;
  const run = gateRunOf(Object.values(entry.runs ?? {}), gateKeysOf(project));
  return { ...own, run: run ? publicRun(run) : working.run };
}

/** The test state of the code that the next commit will hold: the "staged" answer of testAnswer without its run. */
export function stagedTestState(project) {
  const { run: _run, verdict: _verdict, ...facts } = testAnswer(project, "staged");
  return facts;
}

/**
 * Records the test run of a shell command (hooks/test-results.mjs): its name, and the pass and fail counts of
 * its output, or `cut` (and `failing`) when the summary is not in the output. A command that runs no tests records
 * nothing. Each run keeps the fingerprint of the code it tested, and each command its own record, so a green run of
 * one suite does not hide a red run of another. A run counts in the repository of its folder; a folder that the command
 * does not tell counts nowhere, and a red run there puts a doubt in the record of this repository. The time is the
 * runner's own; a run that prints none has the time of the command (`ms`), when the command is that run only. A test run
 * in the background (no `exit`) with an `outputPath` is recorded when that file ends. `context` is the other commands of
 * the row in a gate run (`{ command, dir }` each): they make the row whole for a step that ran alone. Returns the record
 * of this repository or null.
 */
export function recordTestRun(cwd, command, output, { exit = null, ms, outputPath, context = [] } = {}) {
  const here = loadProject(cwd);
  settleBackground(here);
  const read = (project) => readTestSteps(command, output, testRows(project), cwd, exit, context).map((run) => ({ ...run, root: rootOf(run.dir), ...(exit === null && !isCounted(run) ? { pending: true } : {}) }));
  let mine = null;
  for (const root of new Set(read(here).map((run) => run.root))) {
    if (root === null) continue;
    const project = root === realRoot(here.root) ? here : loadProject(root);
    const record = recordRuns(project, read(project).filter((run) => run.root === root), isOnlyStep(command) ? ms : undefined);
    if (project === here) mine = record;
  }
  if (exit === null) watchIfTests(here, command, cwd, outputPath, read(here));
  recordDoubts(here, unknownRedRuns(here, { cwd, command, output, exit, context }));
  return mine;
}

/**
 * Records one step of a gate run (gate-runner.mjs), when the source code is still the code that the step started on.
 * Returns the record of this repository, or null when nothing was recorded.
 */
export function recordGateStep(dir, step, output, { exit, ms, context, code }) {
  if (codeFingerprint(loadProject(dir)) !== code) return null;
  return recordTestRun(dir, step, output, { exit, ms, context });
}

/**
 * The folders that a literal `cd` of a command goes to, from the folder where it starts; null for a `cd` whose target
 * or start is not known.
 */
const cdTargets = (command, cwd) =>
  stepsOf(command, cwd)
    .filter(({ words }) => words[0] === "cd")
    .map(({ words, dir }) => (dir !== null && words.length === 2 && words[1] && !/^-/.test(words[1]) ? resolve(dir, words[1]) : null));

/** Whether each `cd` of a command goes into a known repository other than this one: a lost folder is then not in this repository. */
function isElsewhere(project, command, cwd) {
  const roots = cdTargets(command, cwd).map((target) => (target === null ? null : rootOf(target)));
  return roots.length > 0 && roots.every((root) => root !== null && root !== realRoot(project.root));
}

/** The red runs of a command whose folder is not known: they count in no repository. A project outside git, or a command that moved into other repositories only, has none. */
function unknownRedRuns(project, { cwd, command, output, exit, context = [] }) {
  if (!project.gitDir || isElsewhere(project, command, cwd)) return [];
  return readTestSteps(command, output, testRows(project), cwd, exit, context).filter((run) => run.dir === null && isRed(run));
}

const doubtKey = (command) => `doubt|${command}`;

/** The doubt that a red run in an unknown folder puts in the record of the repository: what ran, with no folder and no test result. */
const doubtOf = (run) => {
  const command = commandOfKey(run.key);
  return { key: doubtKey(command), command, dir: null, passed: null, failed: 0, exit: "failed", failing: true, exitOnly: true, doubt: true };
};

/** Writes a doubt into the record of a repository for each red run in an unknown folder. */
function recordDoubts(project, red) {
  if (red.length) recordRuns(project, red.map(doubtOf));
}

/**
 * What to tell the model when a run of a `gate:*` row has no result that the kit can read (T-20261204-8f1f,
 * D-20261204-b5bd): the gate runner command for that row; null when each run is read, or outside git.
 */
export function unreadGateText(cwd, command, output, exit) {
  const project = loadProject(cwd);
  if (!project.gitDir) return null;
  const runs = readTestSteps(command, output, testRows(project), cwd, exit);
  const rows = [...new Set(runs.filter((run) => /^gate:/.test(run.name ?? "") && run.dir !== null && !isCounted(run)).map((run) => run.name))];
  if (!rows.length) return null;
  const runner = `node "${fileURLToPath(import.meta.url)}" gate ${rows[0].replace(/^gate:/, "")}`;
  return `shark: the run of ${rows.map((r) => `\`${r}\``).join(", ")} is not read: its output was cut or sent to a file, or a later command hid its exit code. Run the row with \`${runner}\`: the gate runner records the result and prints a short summary.`;
}

/**
 * What to tell the model about the red runs of a command that recordTestRun records in no repository, because the
 * command does not give their folder (D-20261201-d64b), and about the doubt that they put in the record of this
 * repository; null when there is none, or outside a git repository.
 */
export function unrecordedRedText(cwd, command, output, exit) {
  const project = loadProject(cwd);
  const red = unknownRedRuns(project, { cwd, command, output, exit });
  if (!red.length) return null;
  const doubts = red.map((run) => ({ command: commandOfKey(run.key), id: hash(doubtKey(commandOfKey(run.key)), 12) }));
  const list = doubts.map(({ command: text }) => `\`${text}\``).join(", ");
  const dismiss = doubts.map(({ id }) => `\`${dismissCommand(project, id, "why")}\``).join(" or ");
  return `shark: ${list} failed in a folder that shark does not know. The test record of this repository (${project.root}) is in doubt: the commit gate refuses a commit of source files until you run the whole suite here again, or ${dismiss} if it ran in another repository. A source edit also ends the doubt.`;
}

const testRows = (project) =>
  Object.entries(project.commands)
    .filter(([key]) => isTestKey(key))
    .flatMap(([key, cmds]) => cmds.flatMap((c) => rowsOf(key, c)));

const realRoot = (dir) => (existsSync(dir) ? realpathSync(dir) : dir);

/** The repository root of a run's folder, or null when the folder is not known or gone. */
const rootOf = (dir) => (dir === null || !existsSync(dir) ? null : realRoot(findRoot(dir)));

/** Adds the runs of one repository to its record. A step that ran no test clears only its own red run. */
function recordRuns(project, found, ms) {
  if (!found.length) return null;
  const blobs = workingBlobs(project);
  const code = fingerprintOf(blobs);
  writeJson(inputsFile(project), { code, files: Object.fromEntries(blobs) });
  const fresh = found.map(({ root: _root, ...run }) => ({ ms, ...run, at: Date.now(), code }));
  const before = new Map(Object.entries(readRecord(project)?.runs ?? {}).filter(([, old]) => old.code === code && old.key));
  const { runs, cleared } = foldAll(before, fresh);
  const tests = fresh.filter((run) => isTestRun(run) && !isCoveredSilence(run, before));
  if (!tests.length) return cleared.length ? showAfter(project, runs) : null;
  return saveRecord(project, shownRun(tests), runs);
}

/** The file that keeps the files of the code of the test record, for `tests why`. */
const inputsFile = (project) => join(cacheDir(project), "test-inputs.json");

/** The files that count for the tests and changed since the code of the test record: [{ path, change, isSource }]. */
function changedSinceRecord(project) {
  let before;
  try {
    before = new Map(Object.entries(JSON.parse(readFileSync(inputsFile(project), "utf8")).files));
  } catch {
    return null; // no run recorded with its files yet
  }
  const now = workingBlobs(project);
  const paths = [...new Set([...before.keys(), ...now.keys()])].sort();
  const change = (path) => (!before.has(path) ? "new" : !now.has(path) ? "deleted" : before.get(path) !== now.get(path) ? "changed" : null);
  return paths.flatMap((path) => (change(path) ? [{ path, change: change(path), isSource: isSource(path) }] : []));
}

/** Why the tests are stale when no file changed since the last test run: the reason of the answer, else the kind of the runs. */
const STALE_REASONS = [
  ["unread", "the last test run on this code gave no result that shark could read (a background run, or its output was cut or went to a file)"],
  ["ranNoTest", "the last test run on this code ran no test"],
  ["notGate", "the tests that ran on this code are not the gate row"],
];

/** The line of `tests why` for a stale state with no changed file. */
function staleReason(project, answer) {
  const named = STALE_REASONS.find(([key]) => answer[key]);
  if (named) return `stale: ${named[1]}. Run the gate.`;
  if (currentRuns(project, readRecord(project)).length) return "stale: the runs on this code are not a run of the gate row (a step of the row alone with no test summary, or a run with no test). Run the gate.";
  return "stale: no test run on this code. Run the gate.";
}

/** The lines of `tests why` for a stale state. */
function staleWhy(project, answer) {
  const changed = changedSinceRecord(project);
  if (!changed?.length) return [staleReason(project, answer)];
  const health = fileURLToPath(import.meta.url);
  const lines = changed.map(({ path, change, isSource: source }) => `  ${change}: ${path}${source ? "" : `  (no source file; if no test reads it: node "${health}" tests ignore add ${path} --reason "<why>" --decision <owner decision id>)`}`);
  return [`stale: ${changed.length} ${changed.length === 1 ? "file" : "files"} changed since the last test run:`, ...lines];
}

/**
 * `tests why`: why the test state of the code as it is now is what it is. Red names the red runs; stale names each
 * file that counts for the tests and changed since the last recorded run, with the ignore command for a file that is no
 * source file (D-20261216-1bbc).
 */
export function cmdTestsWhy(project) {
  if (!project.gitDir) return { code: EXIT.CLEAN, text: "code-health: no test state outside git." };
  const answer = testAnswer(project, "working");
  const { state, coverage } = answer;
  if (state === "red") return { code: EXIT.CLEAN, state, text: redRuns(project, "working").map(({ command }) => `red: \`${command}\` failed on this code.`).join("\n") || "red." };
  if (state === "stale") return { code: EXIT.CLEAN, state, changed: changedSinceRecord(project), text: staleWhy(project, answer).join("\n") };
  return { code: EXIT.CLEAN, state, text: state === "green" ? `green (${coverage}): the tests ran on this code.` : "none: the project has no test row and no test run." };
}

/** The short tests line of a gate run: the state, the count of changed files when stale, and the command for the details. */
export function testsLine(project, { state, coverage }) {
  const why = `Details: node "${fileURLToPath(import.meta.url)}" tests why`;
  if (state === "stale") {
    const n = changedSinceRecord(project)?.length;
    return `tests: stale${n ? ` (${n} ${n === 1 ? "file" : "files"} changed since the last test run)` : ""}. ${why}`;
  }
  if (state === "red") return `tests: red: ${redRuns(project, "working").map(({ command }) => `\`${command}\``).join(", ") || "a run"} failed on this code. ${why}`;
  return `tests: ${state}${coverage ? ` (${coverage})` : ""}. This is the test state of the code as it is now.`;
}

/** Saves the runs that are left when a step without a test cleared a red one; the record shows one of them, or nothing. */
function showAfter(project, runs) {
  if (runs.size) saveRecord(project, shownRun([...runs.values()]), runs);
  else rmSync(testRunFile(project), { force: true });
  return null;
}

function saveRecord(project, shown, runs) {
  const last = publicRun(shown);
  writeJson(testRunFile(project), { ...last, runs: Object.fromEntries(runs) });
  return last;
}

/** The test run that stands for this repository: a red run on the code as it is now, else the last run; or null. */
export function lastTestRun(project) {
  const last = readRecord(project);
  if (!last) return null;
  const { runs: _runs, ...run } = last;
  const red = currentRuns(project, last).find(isRed);
  return red ? publicRun(red) : run;
}

/** The dismissed run that stands for a repository where only the staged part was tested, or null. */
function dismissedStagedRun(project) {
  const run = stagedEntries(project).map(([, staged]) => staged).find(isDismissed);
  return run ? publicRun(run) : null;
}

/**
 * What the grade and the pane show of the tests: the answer of testAnswer for the code as it is now, with the dismissed
 * runs (D-20261201-5f8a); null when no run is known.
 */
function shownTests(project) {
  const { run, coverage, state, verdict, ...reasons } = testAnswer(project, "working");
  if (!run) return null;
  const dismissed = dismissedRuns(project);
  return { ...run, state, ...(coverage ? { coverage } : {}), verdict, ...reasons, ...(dismissed.length ? { dismissed } : {}) };
}

/** A grade result as the pane reads it: with the last test run, and with the names of the dimensions that limit the overall grade. */
function shownGrade(result, tests) {
  return withLimitNames(withTests(result, tests));
}

const OPERATOR_DAYS = 14;

const operatorDir = (project) => join(cacheDir(project), "operator");
const operatorMarkerFile = (project, sessionId) => join(operatorDir(project), `${String(sessionId ?? "nosession").replace(/[^\w.-]/g, "_")}.json`);

/** Tells if the marker of `sessionId` exists and names that session. A missing or unreadable marker means off. */
export function cmdOperatorStatus(project, sessionId) {
  if (!sessionId) return { code: EXIT.USAGE, text: "code-health: operator status needs --session <id>." };
  let on = false;
  try {
    on = JSON.parse(readFileSync(operatorMarkerFile(project, sessionId), "utf8")).session_id === sessionId;
  } catch {
    on = false;
  }
  return { code: EXIT.CLEAN, operator: { on }, text: `operator: ${on ? "on" : "off"}` };
}

/** Removes the markers of sessions that started more than OPERATOR_DAYS ago, so the folder does not grow. */
function removeOldMarkers(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (Date.now() - statSync(path).mtimeMs > OPERATOR_DAYS * 86_400_000) rmSync(path, { force: true });
  }
}

/**
 * Records whether the kit started the operator for a session (hooks/operator-start.mjs): one marker for each session in
 * the git folder, `operator/<session>.json`. Without a `record`, the marker of the session is removed. Returns the
 * record, or null outside a git repository.
 */
export function recordOperatorStart(cwd, sessionId, record) {
  const project = loadProject(cwd);
  if (!project.gitDir) return null;
  const dir = operatorDir(project);
  const file = operatorMarkerFile(project, sessionId);
  removeOldMarkers(dir);
  if (record) writeJson(file, record);
  else rmSync(file, { force: true });
  return record ?? null;
}

function dismissedText(runs = []) {
  if (!runs.length) return "";
  const list = runs.map(({ command, reason }) => `\`${command}\` (${reason})`).join(", ");
  return `; ${runs.length} failed ${runs.length === 1 ? "run" : "runs"} with no test result dismissed: ${list}`;
}

const gradeText = (g) =>
  `code-health: grade ${g.overall?.grade ?? "none"} (${g.dimensions.map((d) => `${d.name} ${d.grade ?? "-"}`).join(", ")})` +
  (g.overall?.cappedBy?.length ? `; capped at C by ${g.overall.cappedBy.join(", ")}` : "") +
  (g.overall?.limitedBy?.length ? `; limited by ${g.overall.limitedBy.join(", ")}` : "") +
  (g.stale ? "; stale: something changed since this grade" : "") +
  (g.notVerified?.length ? `; not verified: ${g.notVerified.join("; ")}` : "") +
  (g.tests?.coverage === "partial" ? "; tests green (partial run)" : "") +
  dismissedText(g.tests?.dismissed) +
  ".";

/**
 * Grades the repository (grade.mjs): a full scan for quality and security, arch:check for architecture, the
 * issue comments, the handoff Queue and the accepted findings for known issues. The result is cached in the cache
 * folder; a cached result for the same HEAD, working tree, rows and budgets younger than grade.max_age_min is returned without a
 * scan, unless `force`. A result with a failed check is not cached: the next read tries again.
 */
/** A cached grade for the same key (HEAD, working tree, inputs) that is younger than `grade.max_age_min`, or null. */
// 2: the overall grade carries the blocker cap (cappedBy); a grade cached before it is graded again.
// 3: the cache key holds the working tree too (`tree`), so an uncommitted edit grades again (D-20261129-5a76).
// 5: the key holds the rows, the budgets and the other inputs that git can ignore (`inputs`).
// 4: a check that was not performed caps the grade, and known issues scans the code (D-20261130-e1c0, -fe1a).
// 6: a score rounds down, and `limitedBy` names the dimension that limits the overall grade.
// 7: a dimension without its check caps the grade, also behind a runner (review F4, F5, F6).
const GRADE_FORMAT = 7;

/**
 * A fingerprint of the uncommitted state: each changed or untracked path with its size and change time. An edit, a
 * new file or a deletion changes it; a clean tree gives the same value as long as HEAD stays.
 */
export function treeFingerprint(root) {
  const out = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: root, encoding: "utf8" });
  if (out.status !== 0) return null;
  const hash = createHash("sha1");
  for (const entry of out.stdout.split("\0").filter(Boolean)) {
    const path = entry.slice(3);
    let stat = "gone";
    try {
      const s = statSync(join(root, path));
      stat = `${s.size}:${s.mtimeMs}`;
    } catch {
      // a deleted file keeps "gone"
    }
    hash.update(`${entry}\0${stat}\0`);
  }
  return hash.digest("hex");
}

/**
 * A fingerprint of the grade's inputs that git can ignore, so treeFingerprint does not see them: the rows and budgets
 * (`.shark/local/AGENTS.md`), the rule files that the rows name, the handoff Queue and the accepted findings.
 */
function inputsFingerprint(project) {
  const rows = ["analyze:full", "analyze:file", "arch:check"].flatMap((key) => project.commands[key] ?? []);
  const accepted = loadBaseline(project.root).allow.length;
  return hash(JSON.stringify([rows, project.budgets, analysisInputs(project.root, rows).stamp, queuedItems(project), accepted]));
}

/** The last grade, however old, with `stale` when its key is another one now; null without one of this format. */
function lastGrade(file, key) {
  try {
    const last = JSON.parse(readFileSync(file, "utf8"));
    if (last.format !== key.format) return null;
    return { ...last, cached: true, stale: Object.entries(key).some(([name, value]) => last[name] !== value) };
  } catch {
    return null;
  }
}

/** The file that names the process of a running grade. */
const gradeRunFile = (project) => join(cacheDir(project), "grade-run.json");
/** The total limit of a grade (decision 4ab5): its two rows of ROW_LIMIT_MS. All its commands end by then. */
const GRADE_LIMIT_MS = 2 * ROW_LIMIT_MS;
/** The time that a grade needs after its last command. */
const GRADE_END_MS = 60_000;

/** The recorded run { pid, at }, or null without one or with a broken file. */
function gradeRun(project) {
  try {
    return JSON.parse(readFileSync(gradeRunFile(project), "utf8"));
  } catch {
    return null;
  }
}

/** Whether a grade of this repository runs now: its process lives, and the total limit is not over (the pid can then be another process). */
function isGrading(project) {
  try {
    const run = gradeRun(project);
    process.kill(run.pid, 0);
    return Date.now() - run.at < GRADE_LIMIT_MS + GRADE_END_MS;
  } catch {
    return false; // no run, or a process that ended
  }
}

/** Records the run of a process, and returns the record. */
function recordGradeRun(project, pid) {
  const run = { pid, at: Date.now() };
  writeJson(gradeRunFile(project), run);
  return run;
}

/** Removes the run file when it still holds this run; another grade owns it otherwise. */
function removeGradeRun(project, own) {
  const run = gradeRun(project);
  if (run?.pid === own.pid && run.at === own.at) rmSync(gradeRunFile(project), { force: true });
}

/** Starts `health.mjs grade` as a process that outlives this one; its pid, or undefined when it did not start. */
function spawnGrade(project) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "grade"], { cwd: project.root, detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return child.pid;
}

/**
 * The answer about the grade, for each reader (D-20261203-da20): the last grade, however old, and whether it is stale.
 *
 * @param project - The project of the repository.
 * @returns `grade` (the last grade or null), `at` (its time), `stale` (null without a grade), `running` with `since`
 *   (the start of the run that grades now), and `skip`: why no grade starts now (`off`, `no-git`, `never-graded`,
 *   `running`, `current`), or null when one starts.
 */
export function gradeAnswer(project) {
  const last = project.gitDir ? lastGrade(join(cacheDir(project), "grade.json"), gradeKey(project)) : null;
  const run = isGrading(project) ? gradeRun(project) : null;
  const skip = gradeSkip(project, last, run);
  return { grade: last, at: last?.at ?? null, stale: last ? last.stale : null, running: Boolean(run), since: run?.at ?? null, skip };
}

/** The reason that no background grade starts, or null (D-20261203-63f2: the same while work is pending). */
function gradeSkip(project, last, run) {
  if (String(project.budgets["hook.grade"]).toLowerCase() === "off") return "off";
  if (!project.gitDir) return "no-git";
  if (!last) return "never-graded";
  if (run) return "running";
  return last.stale ? null : "current";
}

/**
 * Grades in the background when the last grade is stale (D-20261130-ec07, D-20261203-63f2; hooks/health-review.mjs at
 * the end of a turn). None starts without a last grade (nobody asked for one here), with `hook.grade: off`, or during
 * another run. Returns `{ started, reason }`: the reason is the `skip` of gradeAnswer, or `no-pid` when the start failed.
 */
export function startGrade(project, start = spawnGrade) {
  const { skip } = gradeAnswer(project);
  if (skip) return { started: false, reason: skip };
  const pid = start(project);
  if (pid === undefined) return { started: false, reason: "no-pid" };
  if (gradeRun(project)?.pid !== pid) recordGradeRun(project, pid);
  return { started: true, reason: "stale" };
}

function lastGradeResult(project) {
  const { grade: last, running, since, skip } = gradeAnswer(project);
  const graded = last && shownGrade({ ...last, running, runningSince: since, skip }, shownTests(project));
  return { code: EXIT.CLEAN, grade: graded, text: graded ? gradeText(graded) : "code-health: not graded yet." };
}

function cachedGrade(file, key, maxAgeMs) {
  if (!existsSync(file)) return null;
  try {
    const cached = JSON.parse(readFileSync(file, "utf8"));
    const same = Object.entries(key).every(([name, value]) => cached[name] === value);
    return same && Date.now() - cached.at < maxAgeMs ? cached : null;
  } catch {
    return null; // a broken cache counts as none
  }
}

/** The issue comments of the source files, tracked or new (markers.mjs); null outside a git repository. */
function issueMarkers(project) {
  if (!project.gitDir) return null;
  const files = listed(project, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).filter(isSource);
  return scanMarkers(project.root, withoutGenerated(project.root, files));
}

/**
 * The quality and security inputs of the full scan. A failed complexity command, or none in the row, leaves quality
 * without data; a failed security command, or none, leaves security without data: a scan that did not run never counts
 * as "no findings".
 */
function addFullScan(project, inputs, notVerified, timeLeft) {
  const full = fullFindings(project, timeLeft);
  if (!full) return;
  const key = project.commands["analyze:full"] ? "analyze:full" : "analyze:file";
  const hasSecurity = project.commands[key].some((c) => checksOf(c).security);
  const reason = [...new Set(full.errors)].slice(0, 2).join("; ");
  const hasFailed = (check) => full.failed || full.failedCmds.some((c) => checksOf(c)[check]);
  notVerified.push(...full.errors, ...(full.notes ?? []));
  if (hasFailed("complexity")) inputs.failures.quality = reason;
  else if (!full.isMeasured) inputs.absent.quality = `add a complexity command (Lizard) to the ${key} row`;
  else {
    inputs.functions = full.functions;
    inputs.duplicateRate = full.duplicateRate ?? null;
  }
  if (hasFailed("security")) inputs.failures.security = reason;
  else if (!hasSecurity) inputs.absent.security = `add a security analyzer to the ${key} row`;
  else inputs.securityFindings = full.findings.filter((f) => category(f) === "sec");
}

/** The facts that grade() scores: null for a dimension that has no data. `timeLeft` gives the limit in ms of the next run. */
function gradeInputs(project, notVerified, timeLeft) {
  const inputs = { functions: null, securityFindings: null, archBreaks: null, queued: queuedItems(project), accepted: null, markers: issueMarkers(project), failures: {}, absent: {} };
  addFullScan(project, inputs, notVerified, timeLeft);
  const arch = project.commands["arch:check"];
  if (arch) {
    const run = runRow(arch, {}, { cwd: project.root, budgets: project.budgets, timeoutMs: timeLeft() });
    if (run.errors.length) {
      notVerified.push(...run.errors);
      inputs.failures.architecture = run.errors.join("; ");
    } else inputs.archBreaks = flatten(run.log, { root: project.root }).length;
  }
  if (existsSync(baselinePath(project.root))) inputs.accepted = loadBaseline(project.root).allow?.length ?? 0;
  inputs.securityGaps = securityGaps(trackedSources(project), project.commands["analyze:full"] ?? project.commands["analyze:file"] ?? [], project.root);
  if (inputs.securityGaps.length) notVerified.push(`security not checked for ${inputs.securityGaps.join(", ")}`);
  return inputs;
}

/** What a grade is valid for: its format, HEAD, the working tree and the inputs that git can ignore. */
function gradeKey(project) {
  const head = git(project.root, ["rev-parse", "HEAD"])?.trim() ?? null;
  return { format: GRADE_FORMAT, head, tree: treeFingerprint(project.root), inputs: inputsFingerprint(project) };
}

/** The inputs of a grade; while the scan runs, the run file names this process, unless another grade owns it. */
function scanForGrade(project, notVerified, limitMs) {
  const deadline = Date.now() + limitMs;
  const timeLeft = () => Math.min(ROW_LIMIT_MS, deadline - Date.now());
  const isOther = isGrading(project) && gradeRun(project)?.pid !== process.pid;
  const own = isOther ? null : recordGradeRun(project, process.pid);
  try {
    return gradeInputs(project, notVerified, timeLeft);
  } finally {
    if (own) removeGradeRun(project, own);
  }
}

export function cmdGrade(project, { force = false, cachedOnly = false, limitMs = GRADE_LIMIT_MS } = {}) {
  const file = join(cacheDir(project), "grade.json");
  const key = gradeKey(project);
  if (cachedOnly) return lastGradeResult(project);
  const cached = force ? null : cachedGrade(file, key, Number(project.budgets["grade.max_age_min"]) * 60_000);
  const tests = shownTests(project);
  if (cached) {
    const graded = shownGrade({ ...cached, cached: true }, tests);
    return { code: EXIT.CLEAN, grade: graded, text: gradeText(graded) };
  }
  const notVerified = [];
  const inputs = scanForGrade(project, notVerified, limitMs);
  const result = { ...grade(inputs, project.budgets), ...key, at: Date.now(), notVerified };
  if (Object.keys(inputs.failures).length) rmSync(file, { force: true });
  else writeJson(file, result);
  const graded = shownGrade(result, tests);
  return { code: EXIT.CLEAN, grade: graded, notVerified, text: gradeText(graded) };
}

/** The one word of a review answer: `not-set-up` without a review row, `not-verified` for a base that is no commit, else `findings`, `stale` or `clean`. */
function reviewWord(project, review) {
  if (!hasReviewRow(project)) return "not-set-up";
  if (review.isBadBase) return "not-verified";
  return review.findings.length ? "findings" : review.stale.length ? "stale" : "clean";
}

/**
 * `state`: the three owner answers of a repository in one call, for the pane (D-20261203-da20): `tests` (testAnswer,
 * "working"), `review` (reviewAnswer for `scope`, with its one-word `status`) and `grade` (gradeAnswer, with the test
 * facts that the grade shows).
 */
export function cmdState(project, { scope, sessionBase }) {
  const review = reviewAnswer(project, scope === "live" ? "commit" : scope, { sessionBase });
  const status = reviewWord(project, review);
  const grade = gradeAnswer(project);
  const tests = testAnswer(project, "working");
  const state = { tests, review: { ...review, status }, grade: { ...grade, grade: grade.grade && shownGrade(grade.grade, shownTests(project)) } };
  return { code: EXIT.CLEAN, state, text: `code-health: tests ${tests.state}; review ${status}; grade ${grade.stale === null ? "none" : grade.stale ? "stale" : "current"}${grade.running ? ", running" : ""}.` };
}

// ---------------------------------------------------------------- CLI

const FLAGS = new Set(["--json", "--force", "--status", "--cached"]);

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) opt[a.slice(2)] = true;
    else if (a.startsWith("--")) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      opt[a.slice(2)] = v;
      i++;
    } else pos.push(a);
  }
  return { pos, opt };
}

const USAGE = `usage:
  health.mjs file <path> [--base <ref>] [--near <line>] [--timeout-ms 8000] [--json]
  health.mjs diff [--base <ref>] [--json]
  health.mjs arch
  health.mjs baseline record | compare [--base <ref>] | allow <id> --reason <text> [--lane <name>] | fold
  health.mjs sarif --out <file> [--only sec,arch,cx]
  health.mjs review [--base <ref>] [--status] [--json]
  health.mjs grade [--force | --cached] [--json]
  health.mjs tests dismiss <run> --reason <text> [--json]
  health.mjs tests why [--json]
  health.mjs tests ignore add <glob> --reason <text> --decision <id> | remove <glob> --reason <text> | list [--json]
  health.mjs handoff [--json]
  health.mjs ship [--json]
  health.mjs project [--json]
  health.mjs state [--scope session|live|<base>] [--base <session base>] [--json]
  health.mjs paths [--json]
  health.mjs tips [--json]
  health.mjs operator status --session <id> [--json]
  health.mjs gate <key> [<value> ...] [--repo <name>] [--timeout <minutes>] [--keep-going] [--no-cache] [--from <n>] [--json]
  health.mjs rules add`;

/** `file <path>`: the path made relative to the project root. */
function fileCommand(project, cwd, path, opt) {
  const abs = resolve(cwd, path);
  const real = existsSync(abs) ? realpathSync(abs) : abs;
  const rootReal = realpathSync(project.root);
  const rel = real.startsWith(rootReal + "/") ? real.slice(rootReal.length + 1) : path;
  const near = opt.near ? String(opt.near).split(",").map(Number).filter(Number.isFinite) : [];
  return cmdFile(project, rel.split("\\").join("/"), { base: opt.base ?? "HEAD", near, timeoutMs: Number(opt["timeout-ms"] ?? 8000) });
}

// The other commands, by "command sub" or "command".
const COMMANDS = {
  state: (p, opt) => cmdState(p, { scope: opt.scope ?? "live", sessionBase: opt.base }),
  diff: (p, opt) => cmdDiff(p, { base: opt.base ?? "HEAD" }),
  review: (p, opt) => cmdReview(p, { base: opt.base ?? "HEAD", status: opt.status === true }),
  arch: (p) => cmdArch(p),
  "baseline record": (p) => cmdBaselineRecord(p),
  "baseline compare": (p, opt) => cmdBaselineCompare(p, { base: opt.base ?? "HEAD" }),
  "baseline allow": (p, opt, arg) => cmdBaselineAllow(p, arg, { reason: opt.reason, lane: opt.lane }),
  "baseline fold": (p) => cmdBaselineFold(p),
  "tests dismiss": (p, opt, arg) => cmdTestsDismiss(p, arg, { reason: opt.reason }),
  "tests why": (p) => cmdTestsWhy(p),
  "tests ignore": (p, opt, verb, rest) => cmdTestsIgnore(p.root, verb, rest[0], { reason: opt.reason, decision: opt.decision }),
  "rules add": (p) => cmdRulesAdd(p),
  sarif: (p, opt) => cmdSarif(p, { out: opt.out, only: opt.only }),
  grade: (p, opt) => cmdGrade(p, { force: opt.force === true, cachedOnly: opt.cached === true }),
  handoff: (p) => cmdHandoff(p),
  ship: (p) => cmdShip(p),
  project: (p) => cmdProject(p),
  paths: (p) => cmdPaths(p),
  tips: () => cmdTips(),
  "operator status": (p, opt) => cmdOperatorStatus(p, opt.session),
  hotspots: () => ({ code: EXIT.USAGE, text: "code-health: hotspots comes in a later release (milestone M4)." }),
};

export function main(argv, cwd = process.cwd()) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    return { code: EXIT.USAGE, text: `code-health: ${e.message}\n${USAGE}` };
  }
  const { pos, opt } = args;
  const project = loadProject(cwd);
  const [cmd, sub, arg] = pos;
  if (cmd === "file" && sub) return fileCommand(project, cwd, sub, opt);
  const own = (key) => (Object.hasOwn(COMMANDS, key) ? COMMANDS[key] : null);
  const run = (sub ? own(`${cmd} ${sub}`) : null) ?? own(String(cmd));
  return run ? run(project, opt, arg, pos.slice(3)) : { code: EXIT.USAGE, text: USAGE };
}

if (isMain(import.meta.url) && process.argv[2] === "gate") {
  const kit = { loadProject, codeFingerprint, recordGateStep, testAnswer, testsLine, cacheDir };
  import("./gate-runner.mjs").then(({ gateMain }) => gateMain(process.argv.slice(3), kit)).then((code) => {
    process.exitCode = code;
  });
} else if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const r = main(argv);
  const { code, notVerified = [], findings = [], text = "", files, review, grade: graded, handoff, ship, info, dismissed, status, paths, operator, tips, entries, state, changed, candidates, groups } = r;
  if (argv.includes("--json")) process.stdout.write(JSON.stringify({ code, notVerified, findings, text, files, review, grade: graded ?? undefined, handoff, ship, info, dismissed, status, paths, operator, tips, entries, state, changed, candidates, groups }) + "\n");
  else if (r.text) (r.code === EXIT.USAGE ? process.stderr : process.stdout).write(r.text + "\n");
  else if (r.code === EXIT.ANALYZER || r.code === EXIT.MISSING) process.stderr.write(`code-health: not verified: ${(r.notVerified ?? []).join("; ")}\n`);
  process.exit(r.code);
}
