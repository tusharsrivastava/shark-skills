#!/usr/bin/env node
/**
 * Before `git commit`, `git push` and `gh pr create`: the work must be reviewed by code-health since its last edit, and
 * before a commit its tests must have run on this code (D-20261130-5803: a commit with a failing test breaks bisect).
 * At a stop the model may say "later" (hooks/health-review.mjs); here "later" ends. It runs no analyzer and no test.
 *
 * - Failing tests or open findings: the user is asked.
 * - Not reviewed or not tested, at a commit: the first try is refused with what to run, so the model can run it. The
 *   same state again asks the user, so a check that cannot run never locks a commit. A push or a pull request asks.
 * - A commit of a part: the tests must have passed on the staged source itself (skills/commit-blocks verify-staged.mjs),
 *   not only on the working folder, which still holds the rest.
 * - A folder that the command does not give (`cd "$WT"`): each repository that the command can mean is checked, and the
 *   first one with a reason answers (D-20261201-beb8, D-20261201-f4f3). It is silent when all are clean, and when
 *   LIMIT_MS is over. With more than MAX_CANDIDATES the user is asked.
 * - The decision runs in a child process. At DEADLINE_MS the child and its children are killed: before a commit the user
 *   is asked, before a push or a pull request the hook is silent. A fault of the child is silent. The limit stays under
 *   the timeout of hooks/hooks.json. A child whose hook is killed ends itself (hooks/parent-watch.mjs).
 *
 * Not seen: a commit in `sh -c "..."`, `eval`, an alias, a function of a file, or `"$(...)"` in double quotes; a commit
 * that another program starts (`env git commit`, `command git commit`); and a folder that `command cd` changes.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { findRoot } from "../skills/code-health/scripts/project.mjs";
import { stepsOf } from "../skills/code-health/scripts/shell.mjs";
import { gitStepsOf, isFolder, shellStepsOf } from "./git-steps.mjs";
import { baseOf } from "./wide-commits.mjs";
import { fileList, isReviewed, reviewCommand, workspaceRepos } from "./health-review.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const KINDS = ["commit", "push", "pr"];
const MAX_CANDIDATES = 5;
const LIMIT_MS = 4000;
export const DEADLINE_MS = 12_000;
const FILE = fileURLToPath(import.meta.url);
const DECIDE = "--decide";
const CHILD_ARGS = [FILE, DECIDE, String(process.pid)];

/** The steps that this hook checks: one for each kind and folder, in the order of KINDS. */
function checkedSteps(steps) {
  const real = steps.filter(({ args }) => !args.includes("--dry-run"));
  const isFirst = ({ kind, dir }, i, all) => all.findIndex((s) => s.kind === kind && s.dir === dir) === i;
  return KINDS.flatMap((kind) => real.filter((step) => step.kind === kind)).filter(isFirst);
}

/** What the command does that this hook checks: "commit", "push", "pr". */
export const kindsOf = (command) => [...new Set(checkedSteps(gitStepsOf(stepsOf(command, "/"))).map(({ kind }) => kind))];

function gitOutput(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}

const git = (cwd, args) => gitOutput(cwd, args).trim();

/** The paths that a git list gives. */
const paths = (root, [name, ...args]) => gitOutput(root, [name, "-z", ...args]).split("\0").filter(Boolean);
const untrackedPaths = (root) => paths(root, ["ls-files", "--others", "--exclude-standard"]);
const changedPaths = (root, ...args) => paths(root, ["diff", "--name-only", "--no-renames", ...args]);

/** The commit that the pushed work starts from: the upstream of the branch, else the main branch. */
function pushBase(steps, dir, kind) {
  const upstream = kind === "pr" ? "" : git(dir, ["merge-base", "HEAD", "@{upstream}"]);
  return upstream || baseOf(steps.filter((step) => step.dir === dir), dir);
}

const isAdd = ({ kind }) => kind === "add";
const COMMITS_ALL = /^(-[a-ln-z]*a[a-z]*|--all)$/;
const isCommitOfAll = ({ kind, args }) => kind === "commit" && args.some((word) => COMMITS_ALL.test(word ?? ""));

/** The steps that stage files in a repository. */
function stagingSteps(steps, { dir, root }) {
  const isHere = (step) => step.dir === dir || git(step.dir, ["rev-parse", "--show-toplevel"]) === root;
  return steps.filter((step) => (isAdd(step) || isCommitOfAll(step)) && isHere(step));
}

/** The files that a commit can hold: the staged ones, or every change when the command adds files itself. */
function commitFiles(staging, root) {
  return staging.length ? [...changedPaths(root, "HEAD"), ...untrackedPaths(root)] : changedPaths(root, "--cached");
}

/** What the review says about some files: what is not done, and what is open. */
function reviewParts(h, project, base, files) {
  const status = h.reviewStatus(project, base);
  const stale = (status.review?.stale ?? []).filter((f) => files.has(f));
  const open = status.findings.filter((f) => files.has(f.file)).length;
  return {
    todo: stale.length ? [`not reviewed since the last edit: ${fileList(stale)}. Run: ${reviewCommand(project.root, base)}`] : [],
    open: open ? [`${open} open ${open === 1 ? "finding" : "findings"} (fix or accept: ${reviewCommand(project.root, base)})`] : [],
  };
}

const VERIFY = fileURLToPath(new URL("../skills/commit-blocks/scripts/verify-staged.mjs", import.meta.url));
const RUN = "Run the tests (the gate row of the project)";
const RUN_ALONE = `${RUN} on it alone: node "${VERIFY}" "<test command>"`;
const TODO = {
  code: `no test run since the last edit. ${RUN}`,
  codeNoTest: `the last test run on this code ran no test. ${RUN}`,
  part: `the staged part is not the code that was tested. ${RUN_ALONE}`,
  partNoTest: `the last test run on the staged part ran no test. ${RUN_ALONE}`,
  unknown: "this command stages only a part, so the gate cannot see what it commits. Run git add in its own command",
};

/** What the tests say about the commit: of the staged part, or of the whole folder when the command stages all of it. */
function testParts(h, project, staging) {
  const { state, isPart, ranNoTest } = staging === "all" ? { ...h.testFacts(project), isPart: false } : h.stagedTestState(project);
  if (state === "none") return { todo: [], open: [] };
  if (staging === "part") return { todo: [TODO.unknown], open: [] };
  const reason = `${isPart ? "part" : "code"}${ranNoTest ? "NoTest" : ""}`;
  return {
    todo: state === "stale" ? [TODO[reason]] : [],
    open: state === "red" ? [`tests fail on ${isPart ? "the staged part" : "this code"}`] : [],
  };
}

/** Whether a path is one of the paths that the command adds, or in one of its folders. */
const isAdded = (path, added) => added.some((p) => p === "" || path === p || path.startsWith(`${p}/`));

const CHOOSES_PARTS = /^(-p|--patch|-i|--interactive|-e|--edit|-N|--intent-to-add)$/;
const isUnknownPath = (word) => word === null || CHOOSES_PARTS.test(word) || /[*?[]/.test(word);

/** The paths that a `git add` step names, relative to the root; null when it chooses hunks or a path is not known. */
function addedPaths({ args, dir }, root) {
  if (args.some(isUnknownPath)) return null;
  const here = existsSync(dir) ? realpathSync(dir) : dir; // git gives the root without symbolic links
  const named = args.filter((word) => !word.startsWith("-"));
  if (!named.length && args.some((word) => /^(-A|--all)$/.test(word))) return [""];
  return named.map((word) => relative(root, resolve(here, word)));
}

/** What a commit command stages: "staged" (the index as it is), "all" (every changed source file) or "part" (not known). */
function stagingOf(staging, root, isSource) {
  if (!staging.length) return "staged";
  const untracked = untrackedPaths(root).filter(isSource);
  const changed = [...changedPaths(root).filter(isSource), ...untracked];
  const added = staging.filter(isAdd).map((step) => addedPaths(step, root));
  if (added.includes(null)) return "part";
  const rest = changed.filter((path) => !isAdded(path, added.flat()));
  const left = staging.some(isCommitOfAll) ? rest.filter((path) => untracked.includes(path)) : rest;
  return left.length ? "part" : "all";
}

/** Whether this state of the project is new here; it is remembered, so the second try of the same state is not new. */
function isNewState(project, text) {
  const file = join(project.gitDir, "shark-health", "commit-gate");
  const sum = createHash("sha256").update(text).digest("hex");
  try {
    if (readFileSync(file, "utf8") === sum) return false;
  } catch {
    // no state yet
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, sum);
  return true;
}

/** The answer before a commit, or null. */
function commitAnswer(h, project, steps, dir) {
  const staging = stagingSteps(steps, { dir, root: project.root });
  const files = commitFiles(staging, project.root).filter(h.isSource);
  if (!files.length) return null;
  const review = reviewParts(h, project, "HEAD", new Set(files));
  const tests = testParts(h, project, stagingOf(staging, project.root, h.isSource));
  const open = [...tests.open, ...review.open];
  const todo = [...review.todo, ...tests.todo];
  if (!open.length && !todo.length) return null;
  const reason = [...open, ...todo].join("; ");
  const code = git(project.root, ["hash-object", "--", ...files.slice(0, 200)]);
  const isRefused = !open.length && isNewState(project, `${reason}\n${code}`);
  return { decision: isRefused ? "deny" : "ask", reason };
}

/** The answer before a push or a pull request, or null. */
function pushAnswer(h, project, steps, { dir, kind }) {
  const base = pushBase(steps, dir, kind);
  if (!base) return null;
  const pushed = new Set(changedPaths(project.root, base, "HEAD"));
  const { todo, open } = reviewParts(h, project, base, pushed);
  const reason = [...open, ...todo].join("; ");
  return reason ? { decision: "ask", reason } : null;
}

const isChecked = (h, project) => isReviewed(h, project) && Boolean(project.gitDir);

/** The answer for a checked step in a folder, or null. A step with a folder that is not known counts for this folder. */
function answerIn({ h, steps }, kind, dir) {
  const project = h.loadProject(dir);
  if (!isChecked(h, project)) return null;
  const here = steps.map((step) => (step.dir === null ? { ...step, dir } : step));
  return kind === "commit" ? commitAnswer(h, project, here, dir) : pushAnswer(h, project, here, { dir, kind });
}

const UNKNOWN_FOLDER =
  "the folder of this command comes from a variable, `~` or a substitution, so the gate cannot tell which repository it is for. Run it with a literal path, or approve";
const LITERAL_PATH = "The folder of this command is not known, so this repository can be another one. If it is, run it with a literal path";

/** The folders that a command names in its words and assignments. */
function namedFolders(shellSteps, cwd) {
  const named = shellSteps.flatMap(({ words, env, dir }) => {
    const texts = [...Object.values(env), ...words].filter((text) => text !== null);
    return texts.flatMap((text) => [text, text.slice(text.indexOf("=") + 1)]).map((text) => resolve(dir ?? cwd, text));
  });
  return [...new Set(named)].filter(isFolder);
}

/** The repository of a folder, or null. */
function repositoryOf(dir) {
  const root = findRoot(dir);
  return existsSync(join(root, ".git")) ? realpathSync(root) : null;
}

/** The repositories that a command with an unknown folder can mean: of the session, of the folders that it names, of the workspace. */
function candidates({ h, shellSteps, cwd }) {
  const folders = [cwd, ...namedFolders(shellSteps, cwd), ...workspaceRepos(h.loadProject(cwd))];
  return [...new Set(folders.map(repositoryOf))].filter((root) => root !== null);
}

/** The answer for a step with an unknown folder: of the first candidate repository with a reason, or null. */
function unknownFolderAnswer(gate, kind) {
  const { h } = gate;
  const roots = candidates(gate);
  if (roots.length > MAX_CANDIDATES) return roots.some((root) => isChecked(h, h.loadProject(root))) ? { decision: "ask", reason: UNKNOWN_FOLDER } : null;
  for (const root of roots) {
    if (gate.isLate()) return null;
    const answer = answerIn(gate, kind, root);
    if (answer) return { ...answer, reason: `${root}: ${answer.reason}. ${LITERAL_PATH}` };
  }
  return null;
}

const NAMES = { commit: "commit", push: "push", pr: "pull request" };

/** The answer for a checked step, or null. */
function answerFor(gate, { kind, dir }) {
  const answer = dir === null ? unknownFolderAnswer(gate, kind) : answerIn(gate, kind, dir);
  return answer && { ...answer, reason: `shark code-health, before this ${NAMES[kind]}: ${answer.reason}.` };
}

/** Whether the time of the candidate check is over; the first candidate is always checked. */
function timeLimit(now) {
  const end = now() + LIMIT_MS;
  let checked = 0;
  return () => checked++ > 0 && now() >= end;
}

/** The decision for a call and its reason, or null. `now` gives the time in milliseconds. */
export async function decide(input, { now = () => performance.now() } = {}) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string") return null;
  const isLate = timeLimit(now);
  const cwd = input.cwd || process.cwd();
  const shellSteps = shellStepsOf(command, cwd);
  const steps = gitStepsOf(shellSteps);
  const checked = checkedSteps(steps);
  if (!checked.length) return null;
  const gate = { h: await import("../skills/code-health/scripts/health.mjs"), shellSteps, steps, cwd, isLate };
  for (const step of checked) {
    const answer = answerFor(gate, step);
    if (answer) return answer;
  }
  return null;
}

/** The text that the hook prints for an answer. */
const hookOutput = (answer) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: answer.decision, permissionDecisionReason: answer.reason } });

const isHookOutput = (text) => {
  try {
    return typeof JSON.parse(text)?.hookSpecificOutput?.permissionDecision === "string";
  } catch {
    return false;
  }
};

/** Runs a child process with the input, and gives its output; null when it fails or runs over the limit. The kill takes the whole group. */
function runChild({ input, args, limitMs, start }) {
  return new Promise((done) => {
    let out = "";
    const child = start(process.execPath, args, { detached: true, stdio: ["pipe", "pipe", "ignore"] });
    const finish = (value) => {
      clearTimeout(timer);
      done(value);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish(null);
    }, limitMs);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stdin.on("error", () => {});
    child.on("error", () => finish(""));
    child.on("close", (code) => finish(code === 0 ? out : ""));
    child.stdin.end(input);
  });
}

/** The command of a hook input, or null when the text is no JSON or holds no command. */
function commandOf(raw) {
  try {
    const command = JSON.parse(raw)?.tool_input?.command;
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

/** The text that the hook prints at the limit: an ask before a commit, nothing before a push or a pull request. */
function lateOutput(kinds, limitMs) {
  if (!kinds.includes("commit")) return "";
  return hookOutput({ decision: "ask", reason: `shark code-health: the check did not end in ${limitMs / 1000} s, so it could not tell if the commit is reviewed and tested. Approve if it is.` });
}

/**
 * Gives the text that the hook prints for one call: the answer of a child process, or at the limit an ask before a commit.
 *
 * @param {string} raw The hook input, as the JSON text that Claude Code sends.
 * @param {{ limitMs?: number, args?: string[], start?: typeof spawn }} [options] The time limit in milliseconds, the arguments of the child process, and the function that starts it.
 * @returns {Promise<string>} The text to print. Empty when the call needs no answer or the check failed.
 * @example
 * await guarded('{"tool_name":"Read","tool_input":{}}') // ""
 */
export async function guarded(raw, { limitMs = DEADLINE_MS, args = CHILD_ARGS, start = spawn } = {}) {
  const command = commandOf(raw);
  const kinds = command === null ? [] : kindsOf(command);
  if (!kinds.length) return "";
  const out = await runChild({ input: raw, args, limitMs, start });
  if (out === null) return lateOutput(kinds, limitMs);
  return isHookOutput(out) ? out : "";
}

function readInput(onEnd) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => onEnd(raw));
}

/** Ends this process and its git calls when the hook that started it is gone. */
function endWithParent(parent) {
  const watch = new Worker(new URL("./parent-watch.mjs", import.meta.url), { workerData: parent });
  watch.on("error", () => {});
  watch.unref();
}

/** The child process: decides, and prints the hook output. `parent`: the id of the hook process. */
function decideMain(parent) {
  if (parent) endWithParent(Number(parent));
  readInput(async (raw) => {
    let answer = null;
    try {
      answer = await decide(JSON.parse(raw));
    } catch {
      process.exit(0); // never stop the tool call because of a hook fault
    }
    if (answer) process.stdout.write(hookOutput(answer));
    process.exit(0);
  });
}

/** The hook: the decision runs in a child process, so that a slow git call ends at DEADLINE_MS. */
function main() {
  const [mode, parent] = process.argv.slice(2);
  if (mode === DECIDE) return decideMain(parent);
  readInput(async (raw) => {
    let text = "";
    try {
      text = await guarded(raw);
    } catch {
      text = ""; // never stop the tool call because of a hook fault
    }
    process.stdout.write(text, () => process.exit(0));
  });
}

if (isMain(import.meta.url)) main();
