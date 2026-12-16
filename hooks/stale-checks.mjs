#!/usr/bin/env node
/**
 * Before `git commit`, `git push` and `gh pr create`: the work must be reviewed by code-health since its last edit, and
 * before a commit its tests must have run on this code (D-20261130-5803: a commit with a failing test breaks bisect).
 * At a stop the model may say "later" (hooks/health-review.mjs); here "later" ends. It runs no analyzer and no test.
 *
 * - Failing tests or open findings: the user is asked.
 * - Not reviewed or not tested, at a commit: the first try is refused with what to run, so the model can run it. The
 *   same state again asks the user, so a check that cannot run never locks a commit. A push or a pull request asks.
 * - Only red runs with no test result, at a commit: refused in the same way, with the command that dismisses each with a
 *   reason (D-20261201-5f8a). An answer with another reason names the dismissed runs.
 *   A red run in a folder that shark does not know puts the record in doubt (a red run of this kind): refused in the same
 *   way, with the doubt in the text. A run of the whole suite here, a dismissal or a source edit ends it.
 * - Open tasks (D-20261202-d19c): when a commit touches an open task of the task store (a path of the task covers a
 *   committed file, or its decision id is in the added lines) and the store is not in the commit, the first try is
 *   refused with the tasks; the same state again passes. It runs also with no code-health rows.
 * - The same state: nothing new since a refusal at this HEAD. For tasks, only the files that touch them count.
 * - A commit of a part: the tests must have passed on the staged source itself (skills/commit-blocks verify-staged.mjs),
 *   not only on the working folder, which still holds the rest.
 * - A folder that the command does not give (`cd "$WT"`): each repository that the command can mean is checked, and the
 *   first one with a reason answers (D-20261201-beb8, D-20261201-f4f3). It is silent when all are clean, and when
 *   LIMIT_MS is over. With more than MAX_CANDIDATES the user is asked.
 *
 * Not seen: a commit in `sh -c "..."`, `eval`, an alias, a function of a file, or `"$(...)"` in double quotes; a commit
 * that another program starts (`env git commit`, `command git commit`); and a folder that `command cd` changes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, hasPlaceholder } from "../skills/code-health/scripts/project.mjs";
import { stepsOf } from "../skills/code-health/scripts/shell.mjs";
import { gitStepsOf, isFolder, shellStepsOf } from "./git-steps.mjs";
import { baseOf } from "./wide-commits.mjs";
import { fileList, isReviewed, reviewCommand, workspaceRepos } from "./health-review.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const KINDS = ["commit", "push", "pr"];
const MAX_CANDIDATES = 5;
const LIMIT_MS = 4000;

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

/** The review scope of a push: its upstream (the owner finds it), else the main branch; a pull request has no upstream. */
const pushScope = (steps, dir, kind) => (kind === "pr" ? baseOf(steps.filter((step) => step.dir === dir), dir) : "push");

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

/** What the review says about some files: what is not done, and what is open. The text names the base that the owner used. */
function reviewParts(h, project, scope, files, options = {}) {
  const { base, stale, findings } = h.reviewAnswer(project, scope, { ...options, files });
  const open = findings.length;
  return {
    todo: stale.length ? [`not reviewed since the last edit: ${fileList(stale)}. Run: ${reviewCommand(project.root, base)}`] : [],
    open: open ? [`${open} open ${open === 1 ? "finding" : "findings"} (fix or accept: ${reviewCommand(project.root, base)})`] : [],
  };
}

const VERIFY = fileURLToPath(new URL("../skills/commit-blocks/scripts/verify-staged.mjs", import.meta.url));
const RUN = "Run the tests (the gate row of the project)";
const RUN_ALONE = `${RUN} on it alone: node "${VERIFY}" "<test command>"`;
const HEALTH = fileURLToPath(new URL("../skills/code-health/scripts/health.mjs", import.meta.url));

/** The key that the gate runner takes for a project: its first `gate:*` row that needs no values, else `test`. */
const gateKeyOf = (project) => Object.entries(project.commands).find(([key, commands]) => key.startsWith("gate:") && !commands.some(hasPlaceholder))?.[0].slice("gate:".length) ?? "test";

const hasScopedRow = (project) => Object.entries(project.commands).some(([key, commands]) => key.startsWith("gate:") && commands.some(hasPlaceholder));

const todoOf = (project) => {
  const scoped = hasScopedRow(project) ? `, or for a change in a part: node "${HEALTH}" gate scoped <the test paths of your change>` : "";
  const run = `Run the gate: node "${HEALTH}" gate ${gateKeyOf(project)}${scoped}`;
  return {
    code: `no test run since the last edit. ${run}`,
    codeNoTest: `the last test run on this code ran no test. ${run}`,
    codeUnread: `the last test run on this code gave no result that shark could read (a background run, or its output went to a file). ${run}`,
    codeNotGate: `the tests that ran on this code are not the gate row. ${run}`,
    part: `the staged part is not the code that was tested. ${RUN_ALONE}`,
    partNoTest: `the last test run on the staged part ran no test. ${RUN_ALONE}`,
    partUnread: `the last test run on the staged part gave no result that shark could read. ${RUN_ALONE}`,
    partNotGate: `the tests that ran on the staged part are not the gate row. ${RUN_ALONE}`,
    unknown: "this command stages only a part, so the gate cannot see what it commits. Run git add in its own command",
  };
};

/** The text of a stale answer: its first reason, else the plain one. */
function staleText({ isPart, ranNoTest, unread, notGate }, project) {
  const reason = [unread && "Unread", ranNoTest && "NoTest", notGate && "NotGate"].find(Boolean) ?? "";
  return todoOf(project)[`${isPart ? "part" : "code"}${reason}`];
}

/** The test answer for the code of the commit: of the staged part, or of the whole folder when the command stages all of it. */
const commitTestAnswer = (h, project, staging) => (staging === "all" ? { ...h.testAnswer(project, "working"), isPart: false } : h.testAnswer(project, "staged"));

/** What the tests say about the commit. */
function testParts(h, project, staging) {
  const answer = commitTestAnswer(h, project, staging);
  const { state, isPart } = answer;
  if (state === "none") return { todo: [], open: [] };
  if (staging === "part") return { todo: [todoOf(project).unknown], open: [] };
  if (state === "red") return redParts(h, project, isPart);
  return { todo: state === "stale" ? [staleText(answer, project)] : [], open: [] };
}

const noResultText = (h, project, { id, command }) =>
  `\`${command}\` failed with no test result (run ${id}). Run it again, or if it was no test failure: ${h.dismissCommand(project, id)}`;

const doubtText = (h, project, { id, command }) =>
  `\`${command}\` failed in a folder that shark does not know, after the last green run here. Run the tests here again, or, if that run was not in this repository: ${h.dismissCommand(project, id, "why")}`;

const textOfRed = (h, project, run) => (run.doubt ? doubtText(h, project, run) : noResultText(h, project, run));

/** What the red runs say: a run with a test result is open, and a run with none can be dismissed. */
function redParts(h, project, isPart) {
  const red = h.redRuns(project, isPart ? "staged" : "working");
  const noResult = red.filter((run) => run.canDismiss);
  const todo = noResult.map((run) => textOfRed(h, project, run));
  if (red.length && noResult.length === red.length) return { todo, open: [] };
  const counted = red.find((run) => !run.canDismiss);
  const where = isPart ? "the staged part" : "this code";
  return { todo, open: [`tests fail on ${where}${counted ? `: \`${counted.command}\`` : ""}${isPart ? lastRunNote(h, project, counted) : ""}`] };
}

/** The note for a red staged part whose last verify-staged call passed but did not cover the red run. */
function lastRunNote(h, project, counted) {
  const last = h.stagedLastRun(project);
  return counted && last?.isGreen && last.command !== counted.command ? `; the last run passed but does not cover it: \`${last.command}\`` : "";
}

/** The dismissed runs, for an answer that has another reason. */
const dismissedNotes = (h, project) => h.dismissedRuns(project).map(({ command, reason }) => `dismissed: \`${command}\` (${reason})`);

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

/** What a commit command stages: "staged" (the index as it is), "all" (every changed file that counts for the tests) or "part" (not known). */
function stagingOf(staging, root, counts) {
  if (!staging.length) return "staged";
  const untracked = untrackedPaths(root).filter(counts);
  const changed = [...changedPaths(root).filter(counts), ...untracked];
  const added = staging.filter(isAdd).map((step) => addedPaths(step, root));
  if (added.includes(null)) return "part";
  const rest = changed.filter((path) => !isAdded(path, added.flat()));
  const left = staging.some(isCommitOfAll) ? rest.filter((path) => untracked.includes(path)) : rest;
  return left.length ? "part" : "all";
}

/** Each file that exists, with the hash of its content in the working folder. */
function contentMarks(root, files) {
  const here = files.filter((file) => existsSync(join(root, file))).slice(0, 200);
  const hashes = here.length ? git(root, ["hash-object", "--", ...here]).split("\n") : [];
  return here.map((file, i) => `${file} ${hashes[i]}`);
}

/** What the gate told at this HEAD, as hashes; nothing after another commit. */
function toldMarks(file, head) {
  try {
    const [at, ...told] = readFileSync(file, "utf8").split("\n");
    return at === head ? told : [];
  } catch {
    return [];
  }
}

/**
 * Whether one of the marks was not told at this HEAD; all are remembered. A try that brings nothing new is not new, also
 * when the command has another form (`git add x && git commit`, then `git commit`).
 */
function isNewState(project, marks) {
  const file = join(project.gitDir, "shark-health", "commit-gate");
  const head = `HEAD ${git(project.root, ["rev-parse", "--verify", "-q", "HEAD"])}`;
  const told = toldMarks(file, head);
  const sums = marks.map((mark) => createHash("sha256").update(mark).digest("hex"));
  if (sums.every((sum) => told.includes(sum))) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [head, ...new Set([...told, ...sums])].join("\n"));
  return true;
}

/**
 * What review and tests say about a commit; nothing when the project has no code-health rows. The review reads its
 * source files; the tests count each file that counts for them (D-20261216-1bbc), so a commit of only a .yaml file is
 * tested too.
 */
/** A commit with no test input: only a red result on its code counts (D-20261216-8f21). */
function redOnly(h, project, staging) {
  const answer = staging === "part" ? null : commitTestAnswer(h, project, staging);
  return answer?.state === "red" ? redParts(h, project, answer.isPart) : { todo: [], open: [] };
}

function codeParts(h, project, staging, all, isOptedIn) {
  const counts = h.testInputOf(project.root);
  const sources = all.filter(h.isSource);
  if (!isOptedIn) return { todo: [], open: [] };
  if (!all.some(counts)) return redOnly(h, project, stagingOf(staging, project.root, counts));
  const review = sources.length ? reviewParts(h, project, "commit", () => new Set(sources)) : { todo: [], open: [] };
  const tests = testParts(h, project, stagingOf(staging, project.root, counts));
  return { open: [...tests.open, ...review.open], todo: [...review.todo, ...tests.todo] };
}

const TASKS = fileURLToPath(new URL("../skills/handoff/scripts/tasks.mjs", import.meta.url));

/** The added lines of what the commit holds. */
const addedText = (root, staging) =>
  gitOutput(root, ["diff", "-U0", "--no-color", ...(staging.length ? ["HEAD"] : ["--cached"])])
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");

/** The open tasks that a commit touches, when the task store is not in it (D-20261202-d19c). */
function tasksOf(h, project, staging, all) {
  const { tasks } = h.readTasks(project.root);
  return !tasks.length || all.includes(h.TASKS_STORE) ? [] : h.touchedTasks(tasks, all, addedText(project.root, staging));
}

/** What the gate says about the touched tasks. */
function taskParts(h, touched) {
  if (!touched.length) return [];
  const named = touched.map((t) => `${t.list} ${t.id} "${t.title}" (${t.why.slice(0, 3).join(", ")})`).join(", ");
  return [`it touches open tasks: ${named}. If it finishes one, close it (node "${TASKS}" close <id> --reason <why>) and stage ${h.TASKS_STORE}; if not, run the commit again`];
}

/** What a refusal tells: each text with all files of the commit, and each task with only the files that touch it. */
function marksOf(root, { todo, all, touched }) {
  const touching = [...new Set(touched.flatMap(({ why }) => why))];
  return [...todo, ...touched.flatMap(({ id, why }) => why.map((what) => `${id} ${what}`)), ...contentMarks(root, todo.length ? all : touching)];
}

/** The task ids that the gate told in a session; they stay told after a commit. One line for each: `<session> <id>`. */
const sessionFile = (project) => join(project.gitDir, "shark-health", "commit-gate-tasks");

function toldInSession(project, session) {
  try {
    return readFileSync(sessionFile(project), "utf8").split("\n").filter((line) => line.startsWith(`${session} `)).map((line) => line.slice(session.length + 1));
  } catch {
    return [];
  }
}

function rememberInSession(project, session, ids) {
  if (!session || !ids.length) return;
  const file = sessionFile(project);
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [...new Set([...lines, ...ids.map((id) => `${session} ${id}`)])].join("\n"));
}

/** The touched tasks that this session was not told about yet; all of them without a session. */
const untoldTasks = (project, session, touched) => {
  if (!session) return touched;
  const told = toldInSession(project, session);
  return touched.filter(({ id }) => !told.includes(id));
};

/** The answer before a commit, or null. A refusal for tasks only lets the same state pass the second time; in a session, a task that was told once is not told again. */
function commitAnswer(h, project, steps, { dir, isOptedIn, session }) {
  const staging = stagingSteps(steps, { dir, root: project.root });
  const all = commitFiles(staging, project.root);
  const { open, todo } = codeParts(h, project, staging, all, isOptedIn);
  const touched = tasksOf(h, project, staging, all);
  if (!open.length && !todo.length && !untoldTasks(project, session, touched).length) return null;
  const reason = [...open, ...todo, ...taskParts(h, touched), ...(isOptedIn ? dismissedNotes(h, project) : [])].join("; ");
  const isNew = !open.length && isNewState(project, marksOf(project.root, { todo, all, touched }));
  rememberInSession(project, session, touched.map(({ id }) => id));
  if (isNew) return { decision: "deny", reason };
  return open.length || todo.length ? { decision: "ask", reason } : null;
}

/** The answer before a push or a pull request, or null. */
function pushAnswer(h, project, steps, { dir, kind }) {
  const scope = pushScope(steps, dir, kind);
  if (!scope) return null;
  const pushed = (base) => new Set(changedPaths(project.root, base, "HEAD"));
  const { todo, open } = reviewParts(h, project, scope, pushed, { pushFallback: baseOf(steps.filter((step) => step.dir === dir), dir) });
  const reason = [...open, ...todo].join("; ");
  return reason ? { decision: "ask", reason } : null;
}

const isChecked = (h, project) => isReviewed(h, project) && Boolean(project.gitDir);

/** The answer for a checked step in a folder, or null. A step with a folder that is not known counts for this folder. */
function answerIn({ h, steps, session }, kind, dir) {
  const project = h.loadProject(dir);
  if (!project.gitDir) return null;
  const here = steps.map((step) => (step.dir === null ? { ...step, dir } : step));
  if (kind === "commit") return commitAnswer(h, project, here, { dir, isOptedIn: isChecked(h, project), session });
  return isChecked(h, project) ? pushAnswer(h, project, here, { dir, kind }) : null;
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
  const gate = { h: await import("../skills/code-health/scripts/health.mjs"), shellSteps, steps, cwd, isLate, session: input.session_id };
  for (const step of checked) {
    const answer = answerFor(gate, step);
    if (answer) return answer;
  }
  return null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", async () => {
    let answer = null;
    try {
      answer = await decide(JSON.parse(raw));
    } catch {
      process.exit(0); // never stop the tool call because of a hook fault
    }
    if (answer) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: answer.decision, permissionDecisionReason: answer.reason } }));
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
