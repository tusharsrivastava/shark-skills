#!/usr/bin/env node
// A subagent must not end while a background shell or monitor that it started still runs (a lane once left a wait
// loop that ran 3 h 50 min after its report). PostToolUse (Bash, Monitor): when a subagent starts a background task,
// record its id for that agent and tell the agent how to watch it. SubagentStop: when a recorded task of the agent
// still runs, refuse the stop one time with the list; at the next stop the agent goes, and its report says why a
// task stays. The main session is not checked: its runs end in a completion notice that it waits on.
// The record is one file for each session: `<tmp>/shark-background-shells/<session>.jsonl`, one line
// `{"agent","task"}` for each task, and `{"agent","refused":true}` after a refusal. A hook fault never blocks anything.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMain } from "../skills/code-health/scripts/main.mjs";

export const RECORD_DIR = join(tmpdir(), "shark-background-shells");

const fileOf = (dir, session) => join(dir, `${String(session).replace(/[^\w.-]/g, "_")}.jsonl`);

/** The id of the background task that a tool call started, or null. */
function startedTask(input) {
  const response = input?.tool_response;
  if (input?.tool_name === "Bash") return response?.backgroundTaskId || null;
  if (input?.tool_name === "Monitor") return response?.taskId || null;
  return null;
}

function readRecord(file) {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/** The text that tells a subagent how to watch the task that it started. */
export function watchNote(task, output) {
  const where = output ? ` (output: ${output})` : "";
  return (
    `shark: background task ${task} runs${where}. A loop with a fixed end takes its count from a script, never a guess. ` +
    "For a wait with no fixed end, set a snooze: check the task every n min (start with 5; change n as the work needs). " +
    "At each check, see if the output grew; when it did not grow over two checks, the task is stuck: stop it with TaskStop. " +
    "Stop each task that you started before you report."
  );
}

/**
 * Records a background task that a subagent started.
 *
 * @param {object} input The PostToolUse hook input.
 * @param {string} dir The folder of the record files.
 * @returns {string|null} The note for the agent, or null when nothing was recorded.
 */
export function record(input, dir = RECORD_DIR) {
  const task = startedTask(input);
  if (!task || !input.agent_id || !input.session_id) return null;
  mkdirSync(dir, { recursive: true });
  appendFileSync(fileOf(dir, input.session_id), `${JSON.stringify({ agent: input.agent_id, task })}\n`);
  return watchNote(task, input.tool_response?.backgroundOutputPath);
}

/**
 * Checks a stopping subagent for background tasks that it started and that still run.
 *
 * @param {object} input The SubagentStop hook input.
 * @param {string} dir The folder of the record files.
 * @returns {string|null} The reason to refuse the stop, or null to let it stop.
 */
export function check(input, dir = RECORD_DIR) {
  if (!input?.agent_id || !input.session_id) return null;
  const file = fileOf(dir, input.session_id);
  const lines = readRecord(file);
  const own = lines.filter((l) => l.agent === input.agent_id);
  const mine = new Set(own.map((l) => l.task).filter(Boolean));
  if (!mine.size) return null;
  const running = (input.background_tasks ?? []).filter((t) => t?.status === "running" && mine.has(t.id));
  if (running.length && !own.some((l) => l.refused)) {
    appendFileSync(file, `${JSON.stringify({ agent: input.agent_id, refused: true })}\n`);
    const list = running.map((t) => `${t.id} (${t.type}: ${String(t.command ?? t.description ?? "").slice(0, 120)})`).join("; ");
    return (
      `shark: ${running.length} background task(s) that you started still run: ${list}. Stop each one with TaskStop ` +
      "before you report. If one must stay, say in your report why, and who stops it."
    );
  }
  const rest = lines.filter((l) => l.agent !== input.agent_id);
  if (rest.length) writeFileSync(file, rest.map((l) => `${JSON.stringify(l)}\n`).join(""));
  else rmSync(file, { force: true });
  return null;
}

/** The hook output for one input, or null for no output. */
export function decide(input, dir = RECORD_DIR) {
  if (input?.hook_event_name === "PostToolUse") {
    const note = record(input, dir);
    return note && { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note } };
  }
  if (input?.hook_event_name === "SubagentStop") {
    const reason = check(input, dir);
    return reason && { decision: "block", reason };
  }
  return null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    let out = null;
    try {
      out = decide(JSON.parse(raw));
    } catch {
      process.exit(0); // never block because of a hook fault
    }
    if (out) process.stdout.write(JSON.stringify(out));
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
