import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exitOf, outputOf } from "./test-results.mjs";

// Owner decision 2026-11-29: the kit records the test runs, so the grade (and the side pane, which reads it) caps at
// C while tests fail. A failing run exits non-zero: Claude Code then sends PostToolUseFailure with `error`.

const HOOK = fileURLToPath(new URL("./test-results.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "test-results-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}
const hook = (input) => spawnSync("node", [HOOK], { input: JSON.stringify(input), encoding: "utf8" });
const record = (dir) => JSON.parse(readFileSync(join(dir, ".git/shark-health/tests.json"), "utf8"));

test("a failed run (PostToolUseFailure, the output in error) is recorded with its failing count", () => {
  const cwd = repo();
  const r = hook({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "node --test" }, error: "Exit code 1\nℹ pass 4\nℹ fail 2\n", cwd });
  assert.deepEqual([r.status, r.stdout], [0, ""]);
  assert.deepEqual([record(cwd).command, record(cwd).passed, record(cwd).failed], ["node --test", 4, 2]);
});

test("a passing run (PostToolUse) replaces it", () => {
  const cwd = repo();
  hook({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "node --test" }, tool_response: { stdout: "ℹ pass 6\nℹ fail 0\n", stderr: "" }, cwd });
  assert.equal(record(cwd).failed, 0);
});

test("other tools, other commands and bad input: nothing recorded, exit 0, no output", () => {
  const cwd = repo();
  for (const input of [{ tool_name: "Read", tool_input: { file_path: "x" }, cwd }, { tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "ℹ pass 1" }, cwd }]) {
    const r = hook(input);
    assert.deepEqual([r.status, r.stdout], [0, ""]);
  }
  const bad = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8" });
  assert.deepEqual([bad.status, bad.stdout], [0, ""]);
  assert.throws(() => readFileSync(join(cwd, ".git/shark-health/tests.json")));
});

test("outputOf: stdout and stderr, a string response, or the error text", () => {
  assert.equal(outputOf({ tool_response: { stdout: "a", stderr: "b" } }), "a\nb");
  assert.equal(outputOf({ tool_response: "c" }), "c");
  assert.equal(outputOf({ error: "d" }), "d");
});

test("exitOf: ok, failed, and unknown for a background run, an interrupt or a timeout that went to the background", () => {
  assert.equal(exitOf({ hook_event_name: "PostToolUse", tool_input: {}, tool_response: { stdout: "" } }), "ok");
  assert.equal(exitOf({ hook_event_name: "PostToolUseFailure", tool_input: {}, error: "Exit code 1" }), "failed");
  assert.equal(exitOf({ hook_event_name: "PostToolUseFailure", tool_input: {}, error: "x", is_interrupt: true }), null);
  assert.equal(exitOf({ hook_event_name: "PostToolUse", tool_input: { run_in_background: true }, tool_response: {} }), null);
  assert.equal(exitOf({ hook_event_name: "PostToolUse", tool_input: {}, tool_response: { backgroundTaskId: "b1" } }), null);
  assert.equal(exitOf({ hook_event_name: "PostToolUse", tool_input: {}, tool_response: { interrupted: true } }), null);
});
