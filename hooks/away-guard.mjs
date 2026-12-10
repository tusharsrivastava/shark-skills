#!/usr/bin/env node
/**
 * The away guard. While away mode is on, it refuses the calls that must wait for the owner (PreToolUse), and it
 * denies each permission prompt that no judge answered (PermissionRequest), so no call waits for a person.
 * With away mode off, it prints nothing and exits 0. A fault of its own never blocks a call.
 */
import { checkCall, readAllow, readState, record, REASONS, rootOf } from "../skills/operator/scripts/away.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

/**
 * Decides one hook event.
 *
 * @param input - The hook input: `hook_event_name`, `tool_name`, `tool_input`, `agent_id?`.
 * @param root - The project root that holds the away files.
 * @returns The hook output object, or null when away mode is off or the call is not refused.
 */
export function decide(input, root) {
  if (!readState(root).on) return null;
  const call = { tool: input.tool_name, input: input.tool_input };
  const base = { tool: call.tool, input: call.input, ...(input.agent_id ? { agentId: input.agent_id } : {}) };
  if (input.hook_event_name === "PermissionRequest") {
    record(root, { ...base, verdict: "deny", queued: true, reason: REASONS.fallback, by: "fallback" });
    return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: REASONS.fallback } } };
  }
  const answer = checkCall(call, { allow: readAllow(root) });
  if (!answer.hard) return null;
  const queued = ![REASONS.ask, REASONS.plan].includes(answer.reason);
  record(root, { ...base, verdict: "hard-deny", queued, reason: answer.reason, by: "rule" });
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: answer.reason } };
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    try {
      const input = JSON.parse(raw);
      const answer = decide(input, rootOf(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()));
      if (answer) process.stdout.write(JSON.stringify(answer));
    } catch (e) {
      process.stderr.write(`shark away.guard_failed: ${e.message}. The tool call continues.\n`);
    }
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
