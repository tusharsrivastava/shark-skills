#!/usr/bin/env node
/**
 * shark hook (PostToolUse and PostToolUseFailure, Bash): records the last test run of the repository, so that
 * `health.mjs grade` caps the grade at C while tests fail (owner decision 2026-11-29). A failing test command exits
 * non-zero, and Claude Code reports that call as PostToolUseFailure with the output in `error`; both events count.
 *
 * It only observes: it never blocks a call, never prints, and exits 0 on every error. The record is in the git
 * folder (`.git/shark-health/tests.json`), so the work tree does not change.
 */
import { fileURLToPath } from "node:url";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const HEALTH = fileURLToPath(new URL("../skills/code-health/scripts/health.mjs", import.meta.url));

/** The text of a Bash result: stdout and stderr of a success, or the error text of a failure. */
export function outputOf(input) {
  const r = input?.tool_response;
  if (r && typeof r === "object") return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  if (typeof r === "string") return r;
  return typeof input?.error === "string" ? input.error : "";
}

/** Whether the command succeeded: "ok" or "failed"; null when the call did not wait for its end. */
export function exitOf(input) {
  const r = input?.tool_response ?? {};
  if (input?.tool_input?.run_in_background || r.backgroundTaskId || r.interrupted || input?.is_interrupt) return null;
  return input?.hook_event_name === "PostToolUseFailure" ? "failed" : "ok";
}

/** Records the test run of one hook input; the record, or null when the call ran no tests. */
export async function handle(input) {
  const command = input?.tool_input?.command;
  if (input?.tool_name !== "Bash" || typeof command !== "string") return null;
  const { recordTestRun } = await import(HEALTH);
  return recordTestRun(input.cwd || process.cwd(), command, outputOf(input), { exit: exitOf(input), ms: input.duration_ms });
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", async () => {
    try {
      await handle(JSON.parse(raw));
    } catch {
      // Observing failed; the tool call's own result stands.
    }
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
