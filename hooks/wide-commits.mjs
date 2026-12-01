#!/usr/bin/env node
// Before `gh pr create`: when a commit of the branch changes many files, ask the user before the pull request opens.
// One reason can touch many files (a rename), so the hook asks; it does not refuse. Lock files and pure renames do
// not count. SHARK_WIDE_COMMIT_FILES sets the limit (default 6; 0 turns the hook off). In a folder that the command does
// not give (`cd "$WT"`), the branch of the session folder is checked. Not seen: the forms that hooks/stale-checks.mjs lists.
import { execFileSync } from "node:child_process";
import { DEFAULT_MAX, wideCommits } from "../skills/commit-blocks/scripts/split-check.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";
import { stepsOf } from "../skills/code-health/scripts/shell.mjs";
import { gitStepsOf, namedBase } from "./git-steps.mjs";

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return "";
  }
}

/**
 * Gives the commit where a branch starts.
 *
 * @param {ReturnType<typeof gitStepsOf>} steps The steps whose `gh pr create --base` names the base branch.
 * @param {string} cwd The folder of the repository.
 * @returns {string} The commit, empty when there is none.
 */
export function baseOf(steps, cwd) {
  const named = namedBase(steps);
  if (named === null) return "";
  const candidates = named
    ? [`origin/${named}`, named]
    : [tryGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd), "origin/main", "origin/master", "main", "master"];
  for (const ref of candidates.filter(Boolean)) {
    const base = tryGit(["merge-base", "HEAD", ref], cwd);
    if (base) return base;
  }
  return "";
}

/** Added to the reason when the folder of the command is not known: the branch of the session folder was checked. */
const UNKNOWN_FOLDER = " The folder of this command is not known, so this is the branch of the session folder: run it with a literal path, or approve.";

/** The limit of files of a commit, or null when the hook is off. */
function maxFiles(env) {
  const max = Number(env.SHARK_WIDE_COMMIT_FILES ?? DEFAULT_MAX);
  return Number.isFinite(max) && max > 0 ? max : null;
}

/** The question for one `gh pr create` step, or null. */
function wideReason(step, session, max) {
  const cwd = step.dir ?? session;
  const base = baseOf([step], cwd);
  const wide = base ? wideCommits(cwd, base, max) : [];
  if (!wide.length) return null;
  const list = wide.map((w) => `${w.sha} (${w.files} files) ${w.subject}`).join("; ");
  return (
    `shark: ${wide.length} commit(s) of this branch change ${max} or more files: ${list}. A wide commit often holds ` +
    `more than one reason. Split it with shark:commit-blocks (split after the fact), or approve if it has one reason.` +
    (step.dir === null ? UNKNOWN_FOLDER : "")
  );
}

export function decide(input, env = process.env) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string") return null;
  const max = maxFiles(env);
  if (max === null) return null;
  const session = input.cwd || process.cwd();
  for (const step of gitStepsOf(stepsOf(command, session)).filter(({ kind }) => kind === "pr")) {
    const reason = wideReason(step, session, max);
    if (reason) return reason;
  }
  return null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    let reason = null;
    try {
      reason = decide(JSON.parse(raw));
    } catch {
      process.exit(0); // never stop the tool call because of a hook fault
    }
    if (!reason) process.exit(0);
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason },
      }),
    );
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
