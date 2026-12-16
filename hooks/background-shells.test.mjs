import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, decide, record } from "./background-shells.mjs";

const HOOK = fileURLToPath(new URL("./background-shells.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "bg-shells-"));
  dirs.push(dir);
  return dir;
};

const SESSION = "s-1";
const bash = (agent, task) => ({
  hook_event_name: "PostToolUse",
  session_id: SESSION,
  ...(agent && { agent_id: agent }),
  tool_name: "Bash",
  tool_input: { command: "until [ $(ls out | wc -l) -ge 46 ]; do sleep 5; done", run_in_background: true },
  tool_response: { stdout: "", ...(task && { backgroundTaskId: task, backgroundOutputPath: `/t/${task}.output` }) },
});
const monitor = (agent, task) => ({
  hook_event_name: "PostToolUse",
  session_id: SESSION,
  agent_id: agent,
  tool_name: "Monitor",
  tool_response: { taskId: task, persistent: false },
});
const stop = (agent, tasks, active = false) => ({
  hook_event_name: "SubagentStop",
  session_id: SESSION,
  agent_id: agent,
  stop_hook_active: active,
  background_tasks: tasks,
});
const lines = (dir) => readFileSync(join(dir, `${SESSION}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const running = (id, type = "shell") => ({ id, type, status: "running", command: "until [ ... ]; do sleep 5; done" });

describe("record", () => {
  test("a background shell of a subagent: recorded, and the agent gets the watch note", () => {
    const dir = tmp();
    const note = record(bash("lane-a", "b1"), dir);
    assert.match(note, /background task b1 runs \(output: \/t\/b1\.output\)/);
    assert.match(note, /count from a script, never a guess/);
    assert.match(note, /snooze: check the task every n min/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `${SESSION}.jsonl`), "utf8")), { agent: "lane-a", task: "b1" });
  });

  test("a monitor of a subagent is recorded", () => {
    const dir = tmp();
    assert.ok(record(monitor("lane-a", "m1"), dir));
    assert.match(check(stop("lane-a", [running("m1", "monitor")]), dir), /m1 \(monitor:/);
  });

  test("the main session and a foreground command: nothing is recorded", () => {
    const dir = tmp();
    assert.equal(record(bash(null, "b1"), dir), null);
    assert.equal(record(bash("lane-a", null), dir), null);
    assert.equal(check(stop("lane-a", [running("b1")]), dir), null);
  });
});

describe("check", () => {
  test("a lane stops while its loop runs: the stop is refused with the list", () => {
    const dir = tmp();
    record(bash("lane-a", "b1"), dir);
    const reason = check(stop("lane-a", [running("b1")]), dir);
    assert.match(reason, /1 background task\(s\) that you started still run: b1 \(shell: until/);
    assert.match(reason, /TaskStop/);
  });

  test("a task of another agent or of the main session is not this lane's", () => {
    const dir = tmp();
    record(bash("lane-a", "b1"), dir);
    record(bash("lane-b", "b2"), dir);
    const reason = check(stop("lane-a", [running("b1"), running("b2"), running("main-run")]), dir);
    assert.match(reason, /b1/);
    assert.doesNotMatch(reason, /b2|main-run/);
  });

  test("the lane stopped its task: the stop goes, and its lines leave the record", () => {
    const dir = tmp();
    record(bash("lane-a", "b1"), dir);
    record(bash("lane-b", "b2"), dir);
    assert.equal(check(stop("lane-a", [{ ...running("b1"), status: "killed" }]), dir), null);
    assert.deepEqual(lines(dir), [{ agent: "lane-b", task: "b2" }]);
  });

  test("the next stop after a refusal goes, and the record is clean: the report says why the task stays", () => {
    const dir = tmp();
    record(bash("lane-a", "b1"), dir);
    assert.ok(check(stop("lane-a", [running("b1")]), dir));
    assert.equal(check(stop("lane-a", [running("b1")], true), dir), null);
    assert.equal(existsSync(join(dir, `${SESSION}.jsonl`)), false);
  });

  test("a stop that another hook refused first is still refused one time", () => {
    const dir = tmp();
    record(bash("lane-a", "b1"), dir);
    assert.ok(check(stop("lane-a", [running("b1")], true), dir));
  });

  test("no record file: the stop goes", () => {
    assert.equal(check(stop("lane-a", [running("b1")]), tmp()), null);
  });
});

describe("decide and the script", () => {
  test("decide gives the PostToolUse context and the SubagentStop block", () => {
    const dir = tmp();
    assert.equal(decide(bash("lane-a", "b1"), dir).hookSpecificOutput.hookEventName, "PostToolUse");
    assert.equal(decide(stop("lane-a", [running("b1")]), dir).decision, "block");
    assert.equal(decide({ hook_event_name: "Stop" }, dir), null);
  });

  test("bad input: the script prints nothing and exits 0", () => {
    const out = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
    assert.equal(out.status, 0);
    assert.equal(out.stdout, "");
  });
});
