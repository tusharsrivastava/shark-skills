import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// D-20261201-d64b: a run in a folder that the command does not give counts in no repository, so the model is told.
const UNKNOWN = 'cd "$W" && node --test';
const failure = (command, error, cwd) => ({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command }, error, cwd });
const success = (command, stdout, cwd) => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command }, tool_response: { stdout, stderr: "" }, cwd });

test("a red run in an unknown folder is told at once and not recorded", () => {
  for (const input of [failure(UNKNOWN, "Exit code 1\nℹ pass 4\nℹ fail 2\n"), success(`${UNKNOWN} | tail`, "ℹ pass 4\nℹ fail 2\n"), failure(UNKNOWN, "Exit code 2\nusage\n")]) {
    const cwd = repo();
    const r = hook({ ...input, cwd });
    assert.equal(r.status, 0);
    const { hookSpecificOutput, ...rest } = JSON.parse(r.stdout);
    assert.deepEqual([Object.keys(hookSpecificOutput), hookSpecificOutput.hookEventName, rest], [["hookEventName", "additionalContext"], input.hook_event_name, {}]);
    assert.match(hookSpecificOutput.additionalContext, /`node --test` failed in a folder that shark does not know\./);
    assert.match(hookSpecificOutput.additionalContext, /The test record of this repository \([^)]+\) is in doubt/);
    // Live check 2026-12-05 (T-20261204-329c): a commit with no source file passes during a doubt, by design.
    assert.match(hookSpecificOutput.additionalContext, /the commit gate refuses a commit of source files until/);
    assert.match(hookSpecificOutput.additionalContext, /run the whole suite here again, or `[^`]*tests dismiss [0-9a-f]{12} --reason "<why>"` if it ran in another repository/);
  }
});

const doubts = (dir) => Object.values(record(dir).runs).filter((run) => run.doubt);

test("a red run in an unknown folder writes one doubt: its command, its time and no folder", () => {
  for (const input of [failure(UNKNOWN, "Exit code 1\nℹ pass 4\nℹ fail 2\n"), failure(UNKNOWN, "Exit code 2\nusage\n")]) {
    const cwd = repo();
    const before = Date.now();
    hook({ ...input, cwd });
    const [doubt, ...more] = doubts(cwd);
    assert.deepEqual([more.length, doubt.command, doubt.dir, doubt.failing, doubt.exitOnly, doubt.at >= before], [0, "node --test", null, true, true, true]);
    assert.equal(Object.keys(record(cwd).runs).length, 1);
  }
});

test("the same failure twice keeps one doubt", () => {
  const cwd = repo();
  for (let i = 0; i < 2; i++) hook(failure(UNKNOWN, "Exit code 2\nusage\n", cwd));
  assert.equal(doubts(cwd).length, 1);
});

test("a run that did not finish, a green run and a run outside a git repository write no doubt", () => {
  const cwd = repo();
  const plain = mkdtempSync(join(tmpdir(), "test-results-"));
  dirs.push(plain);
  for (const input of [
    { ...failure(UNKNOWN, "Exit code 2\nusage\n", cwd), is_interrupt: true },
    { ...success(UNKNOWN, "ℹ pass 4\nℹ fail 0\n", cwd), tool_input: { command: UNKNOWN, run_in_background: true } },
    success(UNKNOWN, "ℹ pass 4\nℹ fail 0\n", cwd),
    failure(UNKNOWN, "Exit code 2\nusage\n", plain),
  ])
    hook(input);
  assert.equal(existsSync(join(cwd, ".git/shark-health/tests.json")), false);
  assert.equal(existsSync(join(plain, ".git/shark-health/tests.json")), false);
});

test("a bad input writes nothing", () => {
  const cwd = repo();
  spawnSync("node", [HOOK], { input: "{", encoding: "utf8", cwd });
  assert.equal(existsSync(join(cwd, ".git/shark-health/tests.json")), false);
});

test("a red run in an unknown folder keeps the record of the run in the known one", () => {
  const cwd = repo();
  const r = hook(failure(`node --test a.test.mjs; ${UNKNOWN}`, "Exit code 1\nℹ pass 1\nℹ fail 0\nℹ pass 4\nℹ fail 2\n", cwd));
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /^shark: `node --test` failed/);
  assert.deepEqual([record(cwd).runs[Object.keys(record(cwd).runs)[0]].passed, doubts(cwd).length, Object.keys(record(cwd).runs).length], [1, 1, 2]);
});

test("a red run in a folder that a literal assignment of the same command gives is recorded there, with no doubt", () => {
  const cwd = repo();
  const r = hook(failure(`P=${cwd}; cd "$P" && node --test`, "Exit code 1\nℹ pass 4\nℹ fail 2\n", cwd));
  assert.deepEqual([r.status, r.stdout, doubts(cwd).length], [0, "", 0]);
  assert.deepEqual([record(cwd).command, record(cwd).passed, record(cwd).failed], ["node --test", 4, 2]);
});

test("a run in a known folder, or a green run, gives no context", () => {
  const cwd = repo();
  const plain = mkdtempSync(join(tmpdir(), "test-results-"));
  dirs.push(plain);
  for (const input of [
    success(UNKNOWN, "ℹ pass 4\nℹ fail 0\n", cwd),
    success(`${UNKNOWN} | tail -1`, "ok\n", cwd),
    failure("node --test", "Exit code 1\nℹ pass 4\nℹ fail 2\n", cwd),
    failure(`cd ${cwd} && node --test`, "Exit code 1\nℹ pass 4\nℹ fail 2\n", cwd),
    failure('cd "$W" && ls', "Exit code 1\n2 failing\n", cwd),
    { ...failure(UNKNOWN, "ℹ fail 2\n", cwd), tool_name: "Read" },
    { ...failure(UNKNOWN, "ℹ pass 4\nℹ fail 2\n", cwd), hook_event_name: "Stop" },
    failure(UNKNOWN, "ℹ pass 4\nℹ fail 2\n", plain),
    failure(UNKNOWN, "ℹ pass 4\nℹ fail 2\n", 5),
  ]) {
    const r = hook(input);
    assert.deepEqual([r.status, r.stdout], [0, ""], JSON.stringify(input));
  }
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

const GATE_RUNNER = `node "${fileURLToPath(new URL("../skills/code-health/scripts/health.mjs", import.meta.url))}" gate`;
const GATE_SUMMARY = "shark gate gate:fast: passed. 1 step ok.\n  step 1: ok (0.1 s): node --test a.test.mjs\n  tests: green (whole). This is the test state of the code as it is now.\n";

test("test-results: the gate runner is not a test run for the hook", () => {
  const cwd = repo();
  const background = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `${GATE_RUNNER} full`, run_in_background: true }, tool_response: { backgroundTaskId: "b1", backgroundOutputPath: join(cwd, "out.txt") }, cwd };
  assert.deepEqual([hook(background).status, existsSync(join(cwd, ".git/shark-health/background.json")), existsSync(join(cwd, ".git/shark-health/tests.json"))], [0, false, false]);
  hook(success(`${GATE_RUNNER} test x.mjs --test`, `${GATE_SUMMARY}ℹ pass 4\nℹ fail 0\n`, cwd));
  assert.equal(existsSync(join(cwd, ".git/shark-health/tests.json")), false);
});

// T-20261204-8f1f, D-20261204-b5bd: product bench P4 (2026-12-04): agents ran a gate row by hand through `| tail`, so the
// kit read nothing. The hook names the gate runner when it cannot read a run of a gate row.
test("an unread run of a gate row gets the gate runner hint; a readable run gets none", () => {
  const cwd = repo();
  writeFileSync(join(cwd, "AGENTS.md"), "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `gate:fast` | `go test ./...` | |\n");
  const cut = hook(success("go test ./... 2>&1 | tail -30", "ok  \tx/a\t0.1s\n", cwd));
  const context = JSON.parse(cut.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
  assert.match(context, /not read/);
  assert.match(context, /health\.mjs" gate fast/);
  const plain = hook(success("go test ./...", "ok  \tx/a\t0.1s\n", cwd));
  assert.equal(plain.stdout, "");
});

function committed() {
  const dir = repo();
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) execFileSync("git", ["config", k, v], { cwd: dir });
  execFileSync("mkdir", ["-p", join(dir, "sub")]);
  writeFileSync(join(dir, "sub", "x"), "x\n");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "base"], { cwd: dir });
  return dir;
}
const LOST_RED = (folder) => `cd ${folder}/sub && sed -n 1p x && cd .. && node --test a.test.mjs; node --test b.test.mjs`;
const LOST_OUTPUT = "x\nℹ pass 3\nℹ fail 0\nℹ pass 5\nℹ fail 2\n";

test("a red run in a lost folder after a cd into a linked worktree or another repository leaves the record of the hook's repository as it was", () => {
  const main = committed();
  const worktree = join(main, ".claude", "worktrees", "lane");
  execFileSync("git", ["worktree", "add", "-q", "--detach", worktree], { cwd: main });
  const other = committed();
  for (const folder of [worktree, other]) {
    const r = hook(success(LOST_RED(folder), LOST_OUTPUT, main));
    assert.equal(existsSync(join(main, ".git/shark-health/tests.json")), false, folder);
    assert.doesNotMatch(r.stdout, new RegExp(`test record of this repository \\(${main}\\) is in doubt`), folder);
  }
});

test("a red run in a lost folder after a cd inside the hook's repository still makes the record of that repository red", () => {
  const main = committed();
  hook(success(LOST_RED(main), LOST_OUTPUT, main));
  assert.equal(Object.values(record(main).runs).some((run) => run.failing === true || run.failed > 0), true);
});
