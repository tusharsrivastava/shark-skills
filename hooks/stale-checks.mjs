#!/usr/bin/env node
/**
 * Before `git commit`, `git push` and `gh pr create`: the work must be reviewed by code-health since its last edit, and
 * before a commit its tests must have run on this code (D-20261130-5803: a commit with a failing test breaks bisect).
 * At a stop the model may say "later" (hooks/health-review.mjs); here "later" ends. It runs no analyzer and no test.
 *
 * - Failing tests or open findings: the user is asked.
 * - Not reviewed or not tested, at a commit: the first try is refused with what to run, so the model can run it. The
 *   same state again asks the user, so a check that cannot run never locks a commit. A push or a pull request asks.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { withoutHeredocs } from "../skills/code-health/scripts/shell.mjs";
import { baseOf, dirOf } from "./wide-commits.mjs";
import { fileList, isReviewed, reviewCommand } from "./health-review.mjs";

// At the start of a command step: `git [options] commit|push`, or `gh pr create`. Env assignments may come first.
const STEP = String.raw`(?:^|[;&|(\n]\s*)\s*(?:\w+=\S*\s+)*`;
const GIT = String.raw`git\s+(?:-C\s+(\S+)\s+|-c\s+\S+\s+)*`;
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

/** The folder of a checked command: its `cd` steps, then `git -C`. */
function folderOf(command, cwd, kind) {
  const dir = dirOf(command, cwd, KINDS[kind]);
  const named = KINDS[kind].exec(bare(command))?.[1];
  return named && named !== "Q" ? resolve(dir, named) : dir;
}

/** The commit that the pushed work starts from: the upstream of the branch, else the main branch. */
function pushBase(command, dir, kind) {
  const upstream = kind === "pr" ? "" : git(dir, ["merge-base", "HEAD", "@{upstream}"]);
  return upstream || baseOf(command, dir);
}

const lines = (text) => text.split("\n").filter(Boolean);

/** The files that a commit can hold: the staged ones, or every change when the command adds files itself. */
function commitFiles(command, root) {
  const text = bare(command);
  const addsItself = /\bgit\s+[^;&|\n]*\badd\b/.test(text) || /\bcommit\b[^;&|\n]*\s(-[a-z]*a[a-z]*|--all)(\s|$)/.test(text);
  if (!addsItself) return lines(git(root, ["diff", "--cached", "--name-only", "--no-renames"]));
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

function testParts(h, project) {
  const state = h.testState(project);
  return {
    todo: state === "stale" ? ["no test run since the last edit. Run the tests (the gate row of the project)"] : [],
    open: state === "red" ? ["tests fail on this code"] : [],
  };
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
function commitAnswer(h, project, command) {
  const files = commitFiles(command, project.root).filter(h.isSource);
  if (!files.length) return null;
  const review = reviewParts(h, project, "HEAD", new Set(files));
  const tests = testParts(h, project);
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

/** The decision for a call and its reason, or null. */
export async function decide(input) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string") return null;
  const kinds = kindsOf(command);
  if (!kinds.length) return null;
  const h = await import("../skills/code-health/scripts/health.mjs");
  for (const kind of kinds) {
    const answer = answerFor(h, command, { kind, dir: folderOf(command, input.cwd || process.cwd(), kind) });
    if (answer) return { ...answer, reason: `shark code-health, before this ${kind === "pr" ? "pull request" : kind}: ${answer.reason}.` };
  }
  return null;
}

function answerFor(h, command, { kind, dir }) {
  const project = h.loadProject(dir);
  if (!isReviewed(h, project) || !project.gitDir) return null;
  return kind === "commit" ? commitAnswer(h, project, command) : pushAnswer(h, project, command, { dir, kind });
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

if (import.meta.url === `file://${process.argv[1]}`) main();
