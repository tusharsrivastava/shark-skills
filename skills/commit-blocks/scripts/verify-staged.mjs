#!/usr/bin/env node
// Runs a test command on exactly what the next commit will hold: HEAD and the staged change, in a temporary worktree.
// The branch, the index and the working folder do not change. The result is recorded, so the commit gate
// (hooks/stale-checks.mjs) knows that this staged part was tested.
//
//   verify-staged.mjs [--setup <command>] "<test command>"
//
//   --setup   a command that runs first in the worktree (the project's `setup` row, for example "npm ci"), when the
//             tests need build or install folders that git does not hold.
//
// Give the test command as one argument, for example "node --test hooks/*.test.mjs && pytest".
//
// Exit codes: the exit code of the test command; 2 a usage error, a failed setup, a command that runs no tests, or a
// staged part that changed during the run (nothing is recorded).
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissCommand, isGateRunner, isStagedRunGreen, loadProject, recordStagedRun, redRuns, stagedFingerprint } from "../../code-health/scripts/health.mjs";
import { isMain } from "../../code-health/scripts/main.mjs";

const MAX_OUTPUT = 256 * 1024 * 1024;
const USAGE = 'verify-staged: usage: verify-staged.mjs [--setup <command>] "<test command>"';

const stop = (text) => ({ code: 2, error: `verify-staged: ${text}` });

// A git hook sets GIT_DIR and GIT_INDEX_FILE: in the worktree they would point at the wrong repository.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_(DIR|INDEX_FILE|WORK_TREE|PREFIX)$/.test(key)));

function git(cwd, args, opts = {}) {
  return spawnSync("git", args, { cwd, env: cleanEnv(), maxBuffer: MAX_OUTPUT, ...opts });
}

/** Runs a shell command in the worktree and prints its output; { exit, output }. */
function shell(cwd, command) {
  const r = spawnSync("sh", ["-c", `{ ${command}\n} 2>&1`], { cwd, env: cleanEnv(), encoding: "utf8", maxBuffer: MAX_OUTPUT });
  process.stdout.write(r.stdout ?? "");
  return { exit: r.status ?? 1, output: r.stdout ?? "" };
}

/** Puts HEAD and the staged change in a new worktree; the error text, or null. */
function checkout(root, dir) {
  const added = git(root, ["worktree", "add", "--detach", "--quiet", dir, "HEAD"], { encoding: "utf8" });
  if (added.status !== 0) return `no worktree: ${added.stderr.trim()}`;
  const staged = git(root, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-color"]).stdout;
  if (!staged.length) return null;
  const applied = git(dir, ["apply", "--index"], { input: staged });
  return applied.status === 0 ? null : `the staged change does not apply to HEAD: ${applied.stderr}`;
}

function runIn(project, dir, { command, setup }) {
  const code = stagedFingerprint(project);
  const broken = checkout(project.root, dir);
  if (broken) return stop(broken);
  if (setup && shell(dir, setup).exit !== 0) return stop("the setup failed; no test ran.");
  const { exit, output } = shell(dir, command);
  if (stagedFingerprint(project) !== code) return stop("the staged part changed during the run; run it again.");
  const run = { code, command, output, exit, dir };
  const state = recordStagedRun(project, run);
  if (state === null) return stop("no test run in this command (a gate or test row, or a known test runner); nothing is recorded.");
  return { code: exit, text: `verify-staged: the staged part is ${state}${noteOf(project, state)}${olderRedNote(project, state, isStagedRunGreen(project, run))}` };
}

/** The end of the result text: why the staged part is not green, and how to dismiss a red run with no test result. */
function noteOf(project, state) {
  if (state === "partial") return " (no run that counts for the gate).";
  const [red] = redRuns(project, "staged");
  if (!red) return ".";
  const dismiss = red.canDismiss ? ` It failed with no test result (run ${red.id}); if it was no test failure: ${dismissCommand(project, red.id)}` : "";
  return ` (red: ${red.command}).${dismiss}`;
}

/** The line after the result of a red part when this run passed: the red run is an older run that this run does not cover. */
function olderRedNote(project, state, isGreen) {
  const [red] = state === "red" && isGreen ? redRuns(project, "staged") : [];
  return red ? `\nverify-staged: this run passed; the red run is an older run that this run does not cover: ${red.command}` : "";
}

function optionsOf(argv) {
  const args = [...argv];
  const i = args.indexOf("--setup");
  const setup = i === -1 ? null : args.splice(i, 2)[1];
  return args.length === 1 && setup !== undefined && args[0].trim() ? { command: args[0], setup } : null;
}

export function main(argv, cwd = process.cwd()) {
  const options = optionsOf(argv);
  if (!options) return { code: 2, error: USAGE };
  if (isGateRunner(options.command)) return stop("give the row text, not the gate runner: verify-staged runs the command in a temporary worktree.");
  const project = loadProject(cwd);
  if (!project.gitDir) return stop("not a git repository.");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "verify-staged-")));
  const dir = join(tmp, "wt");
  try {
    return runIn(project, dir, options);
  } finally {
    git(project.root, ["worktree", "remove", "--force", dir]); // the temporary worktree of this run
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const r = main(process.argv.slice(2));
  if (r.text) process.stdout.write(`${r.text}\n`);
  if (r.error) process.stderr.write(`${r.error}\n`);
  process.exitCode = r.code;
}
