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
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutHeredocs } from "../skills/code-health/scripts/shell.mjs";
import { baseOf, dirOf, stepDir } from "./wide-commits.mjs";
import { fileList, isReviewed, reviewCommand } from "./health-review.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

// At the start of a command step: `git [options] commit|push`, or `gh pr create`. Env assignments may come first.
const STEP = String.raw`(?:^|[;&|(\n]\s*)\s*(?:\w+=\S*\s+)*`;
const ARG = String.raw`(?:"[^"]*"|'[^']*'|\S+)`; // one word; a quoted one may hold blanks
const GIT = String.raw`git\s+(?:-[Cc]\s+${ARG}\s+)*`;
const REST = String.raw`(?=[\s;&|)]|$)(?![^;&|\n]*--dry-run)`;
const KINDS = {
  commit: new RegExp(`${STEP}${GIT}commit${REST}`),
  push: new RegExp(`${STEP}${GIT}push${REST}`),
  pr: new RegExp(`${STEP}gh\\s+pr\\s+create${REST}`),
};

/** The command without heredoc bodies and quoted text, where the words are not commands. */
const bare = (command) =>
  withoutHeredocs(command).replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "Q");

/** What the command does that this hook checks: "commit", "push", "pr". */
export const kindsOf = (command) => Object.keys(KINDS).filter((kind) => KINDS[kind].test(bare(command)));

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** A word of the command without its quotes. */
const unquote = (word) => word.replace(/^(["'])(.*)\1$/, "$2");

/**
 * The folder of a checked command: its `cd` steps, then each `git -C`, read from the command as typed (a quoted path is
 * a path). Null when a folder comes from a variable, `~` or a substitution: it cannot be known, and the gate must not
 * decide on the session repository then.
 */
function folderOf(command, cwd, kind) {
  const dir = dirOf(command, cwd, KINDS[kind]);
  const step = KINDS[kind].exec(command)?.[0];
  if (dir === null || step === undefined) return null; // no step in the command as typed: the folder is not known
  return [...step.matchAll(new RegExp(`-C\\s+(${ARG})`, "g"))].reduce((d, m) => stepDir(d, unquote(m[1])), dir);
}

/** The commit that the pushed work starts from: the upstream of the branch, else the main branch. */
function pushBase(command, dir, kind) {
  const upstream = kind === "pr" ? "" : git(dir, ["merge-base", "HEAD", "@{upstream}"]);
  return upstream || baseOf(command, dir);
}

const lines = (text) => text.split("\n").filter(Boolean);

const COMMITS_ALL = /\bcommit\b[^;&|\n]*\s(-[a-z]*a[a-z]*|--all)(\s|$)/;

/** Whether the command stages files itself. */
const addsFiles = (text) => /\bgit\s+[^;&|\n]*\badd\b/.test(text) || COMMITS_ALL.test(text);

/** The files that a commit can hold: the staged ones, or every change when the command adds files itself. */
function commitFiles(command, root) {
  if (!addsFiles(bare(command))) return lines(git(root, ["diff", "--cached", "--name-only", "--no-renames"]));
  return [...lines(git(root, ["diff", "--name-only", "--no-renames", "HEAD"])), ...lines(git(root, ["ls-files", "--others", "--exclude-standard"]))];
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
const TODO = {
  code: "no test run since the last edit. Run the tests (the gate row of the project)",
  part: `the staged part is not the code that was tested. Run the tests (the gate row of the project) on it alone: node "${VERIFY}" "<test command>"`,
  unknown: "this command stages only a part, so the gate cannot see what it commits. Run git add in its own command",
};

/** What the tests say about the commit: of the staged part, or of the whole folder when the command stages all of it. */
function testParts(h, project, staging) {
  const { state, isPart } = staging === "all" ? { state: h.testState(project), isPart: false } : h.stagedTestState(project);
  if (state === "none") return { todo: [], open: [] };
  if (staging === "part") return { todo: [TODO.unknown], open: [] };
  return {
    todo: state === "stale" ? [isPart ? TODO.part : TODO.code] : [],
    open: state === "red" ? [`tests fail on ${isPart ? "the staged part" : "this code"}`] : [],
  };
}

/** Whether a path is one of the paths that the command adds, or in one of its folders. */
const isAdded = (path, added) => added.some((p) => path === p || path.startsWith(`${p}/`));

/** The paths that `git add` steps name, relative to the root; null when a step chooses hunks or a path has a wildcard. */
function addedPaths(text, dir, root) {
  const words = [...text.matchAll(/\bgit\s+(?:-C\s+\S+\s+)?add\s+([^;&|\n]*)/g)].flatMap((m) => m[1].trim().split(/\s+/));
  if (words.some((w) => /^(-p|--patch|-i|--interactive|-e|--edit|-N|--intent-to-add|Q)$|[*?$[`]/.test(w))) return null;
  const here = existsSync(dir) ? realpathSync(dir) : dir; // git gives the root without symbolic links
  if (words.some((w) => /^(-A|--all)$/.test(w)) && words.every((w) => w.startsWith("-"))) return [""];
  return words.filter((w) => !w.startsWith("-")).map((w) => relative(root, resolve(here, w)));
}

/** What a commit command stages: "staged" (the index as it is), "all" (every changed source file) or "part" (not known). */
function stagingOf(command, { dir, root, isSource }) {
  const text = bare(command);
  if (!addsFiles(text)) return "staged";
  const untracked = lines(git(root, ["ls-files", "--others", "--exclude-standard"])).filter(isSource);
  const changed = [...lines(git(root, ["diff", "--name-only", "--no-renames"])).filter(isSource), ...untracked];
  const added = /\bgit\s+[^;&|\n]*\badd\b/.test(text) ? addedPaths(text, dir, root) : [];
  if (added === null) return "part";
  const isAll = (path) => added.includes("") || isAdded(path, added);
  const rest = changed.filter((path) => !isAll(path));
  const left = COMMITS_ALL.test(text) ? rest.filter((path) => untracked.includes(path)) : rest;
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
function commitAnswer(h, project, command, dir) {
  const files = commitFiles(command, project.root).filter(h.isSource);
  if (!files.length) return null;
  const review = reviewParts(h, project, "HEAD", new Set(files));
  const tests = testParts(h, project, stagingOf(command, { dir, root: project.root, isSource: h.isSource }));
  const open = [...tests.open, ...review.open];
  const todo = [...review.todo, ...tests.todo];
  if (!open.length && !todo.length) return null;
  const reason = [...open, ...todo].join("; ");
  const code = git(project.root, ["hash-object", "--", ...files.slice(0, 200)]);
  const isRefused = !open.length && isNewState(project, `${reason}\n${code}`);
  return { decision: isRefused ? "deny" : "ask", reason };
}

/** The answer before a push or a pull request, or null. */
function pushAnswer(h, project, command, { dir, kind }) {
  const base = pushBase(command, dir, kind);
  if (!base) return null;
  const pushed = new Set(lines(git(project.root, ["diff", "--name-only", "--no-renames", base, "HEAD"])));
  const { todo, open } = reviewParts(h, project, base, pushed);
  const reason = [...open, ...todo].join("; ");
  return reason ? { decision: "ask", reason } : null;
}

const UNKNOWN_FOLDER =
  "the folder of this command comes from a variable, `~` or a substitution, so the gate cannot tell which repository it is for. Run it with a literal path, or approve";

/** The question for a command whose folder is not known; null where shark checks nothing (the session project is not opted in). */
function unknownFolderAnswer(h, cwd) {
  const project = h.loadProject(cwd);
  return isReviewed(h, project) && project.gitDir ? { decision: "ask", reason: UNKNOWN_FOLDER } : null;
}

/** The decision for a call and its reason, or null. */
export async function decide(input) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string") return null;
  const kinds = kindsOf(command);
  if (!kinds.length) return null;
  const h = await import("../skills/code-health/scripts/health.mjs");
  for (const kind of kinds) {
    const dir = folderOf(command, input.cwd || process.cwd(), kind);
    const answer = dir === null ? unknownFolderAnswer(h, input.cwd || process.cwd()) : answerFor(h, command, { kind, dir });
    if (answer) return { ...answer, reason: `shark code-health, before this ${kind === "pr" ? "pull request" : kind}: ${answer.reason}.` };
  }
  return null;
}

function answerFor(h, command, { kind, dir }) {
  const project = h.loadProject(dir);
  if (!isReviewed(h, project) || !project.gitDir) return null;
  return kind === "commit" ? commitAnswer(h, project, command, dir) : pushAnswer(h, project, command, { dir, kind });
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
