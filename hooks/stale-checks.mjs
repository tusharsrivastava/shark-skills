#!/usr/bin/env node
/**
 * Before `git push` and `gh pr create`: asks the user when the work to push was not reviewed by code-health since its
 * last edit, or when findings of the review are open (D-20261130-5803). At a stop the model may say "later"
 * (hooks/health-review.mjs); here "later" ends. It asks, it does not refuse. It runs no analyzer.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { baseOf, dirOf } from "./wide-commits.mjs";
import { fileList, isReviewed, reviewCommand } from "./health-review.mjs";

// At the start of a command step: `git [-C dir] push`, or `gh pr create`. Env assignments may come first.
const GATED = /(^|[;&|(\n]\s*)\s*(?:\w+=\S*\s+)*(?:git\s+(?:-C\s+(\S+)\s+)?push\b(?![^;&|\n]*--dry-run)|gh\s+pr\s+create\b)/;

/** The command without heredoc bodies and quoted text, where the words are not commands. */
const bare = (command) =>
  command.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1(?=\n|$)/g, " ").replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "Q");

export const isGated = (command) => GATED.test(bare(command));

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The folder of the gated command: its `cd` steps, then `git -C`. */
function folderOf(command, cwd) {
  const dir = dirOf(command, cwd, GATED);
  const named = GATED.exec(bare(command))?.[2];
  return named && named !== "Q" ? resolve(dir, named) : dir;
}

/** The commit that the pushed work starts from: the upstream of the branch, else the main branch. */
function pushBase(command, dir) {
  const isPr = /\bgh\s+pr\s+create\b/.test(bare(command));
  const upstream = isPr ? "" : git(dir, ["merge-base", "HEAD", "@{upstream}"]);
  return upstream || baseOf(command, dir);
}

/** The question for the user, or null. */
export async function decide(input) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string" || !isGated(command)) return null;
  const h = await import("../skills/code-health/scripts/health.mjs");
  const dir = folderOf(command, input.cwd || process.cwd());
  const project = h.loadProject(dir);
  if (!isReviewed(h, project)) return null;
  const base = pushBase(command, dir);
  return base ? question(h, project, base) : null;
}

/** What is not reviewed or not solved in the commits since `base`, as a question; null when nothing is. */
function question(h, project, base) {
  const pushed = new Set(git(project.root, ["diff", "--name-only", "--no-renames", base, "HEAD"]).split("\n"));
  const status = h.reviewStatus(project, base);
  const stale = status.review.stale.filter((f) => pushed.has(f));
  const open = status.findings.filter((f) => pushed.has(f.file)).length;
  const parts = [stale.length && `not reviewed since the last edit: ${fileList(stale)}`, open && `${open} open ${open === 1 ? "finding" : "findings"}`].filter(Boolean);
  if (!parts.length) return null;
  return `shark code-health: ${parts.join("; ")}. Review first with: ${reviewCommand(project.root, base)}. Or approve to push without it.`;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", async () => {
    let reason = null;
    try {
      reason = await decide(JSON.parse(raw));
    } catch {
      process.exit(0); // never stop the tool call because of a hook fault
    }
    if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } }));
    process.exit(0);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
