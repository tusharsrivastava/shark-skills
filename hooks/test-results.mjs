#!/usr/bin/env node
/**
 * shark hook (PostToolUse and PostToolUseFailure, Bash): records the last test run of the repository, so that
 * `health.mjs grade` caps the grade at C while tests fail (owner decision 2026-11-29). A failing test command exits
 * non-zero, and Claude Code reports that call as PostToolUseFailure with the output in `error`; both events count.
 *
 * It only observes: it never blocks a call, and exits 0 on every error. The record is in the git folder
 * (`.git/shark-health/tests.json`), so the work tree does not change. A red run in a folder that the command does not
 * give is not recorded in a repository of its own. It puts a doubt in the record of the hook's repository, and the
 * hook tells the model (D-20261201-d64b); it prints nothing else.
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

const isBashCall = (input) => input?.tool_name === "Bash" && typeof input.tool_input?.command === "string";

/** Records the test run of one hook input; the record, or null when the call ran no tests. */
export async function handle(input) {
  if (!isBashCall(input)) return null;
  const { recordTestRun } = await import(HEALTH);
  const outputPath = input.tool_response?.backgroundOutputPath;
  return recordTestRun(input.cwd || process.cwd(), input.tool_input.command, outputOf(input), { exit: exitOf(input), ms: input.duration_ms, outputPath });
}

const EVENTS = ["PostToolUse", "PostToolUseFailure"];

/** The hook output that tells the model about a red run that counts in no repository, or a gate run that it cannot read; or null. */
export async function contextOf(input) {
  const hookEventName = input?.hook_event_name;
  if (!isBashCall(input) || !EVENTS.includes(hookEventName)) return null;
  const { unrecordedRedText, unreadGateText } = await import(HEALTH);
  const args = [input.cwd || process.cwd(), input.tool_input.command, outputOf(input), exitOf(input)];
  const additionalContext = [unrecordedRedText(...args), unreadGateText(...args)].filter(Boolean).join("\n");
  return additionalContext ? { hookSpecificOutput: { hookEventName, additionalContext } } : null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", async () => {
    try {
      const input = JSON.parse(raw);
      await handle(input).catch(() => null);
      const context = await contextOf(input);
      if (context) process.stdout.write(JSON.stringify(context));
    } catch {
      // Observing failed; the tool call's own result stands.
    }
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
