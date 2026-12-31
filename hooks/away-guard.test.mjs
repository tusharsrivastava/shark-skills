import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("./away-guard.mjs", import.meta.url));
const DENY_SECRETS = fileURLToPath(new URL("./deny-secrets.mjs", import.meta.url));
const dirs = [];

const SESSION = "S1";

function repo({ on = true, state } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shark-away-hook-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"));
  mkdirSync(join(dir, ".shark/local/away"), { recursive: true });
  if (state !== undefined) writeFileSync(join(dir, `.shark/local/away/${SESSION}.json`), state);
  else if (on) writeFileSync(join(dir, `.shark/local/away/${SESSION}.json`), JSON.stringify({ on: true, since: "2026-12-10T10:00:00.000Z" }));
  return dir;
}

function run(dir, event, tool_name, tool_input, extra = {}) {
  const { env = {}, ...rest } = extra;
  const input = { cwd: dir, session_id: SESSION, hook_event_name: event, tool_name, tool_input, ...rest };
  const r = spawnSync("node", [HOOK], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_CODE_SESSION_ID: "", ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr, json: r.stdout ? JSON.parse(r.stdout) : null };
}

const pre = (dir, tool, input, extra) => run(dir, "PreToolUse", tool, input, extra);
const logLines = (dir, session = SESSION) => readFileSync(join(dir, `.shark/local/away/${session}.log.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));

after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("session", () => {
  test("away-guard: a hard deny fires only for the away session", () => {
    const dir = repo();
    const call = { command: "git push" };
    assert.equal(pre(dir, "Bash", call).json.hookSpecificOutput.permissionDecision, "deny");
    const other = pre(dir, "Bash", call, { session_id: "S2" });
    assert.deepEqual([other.status, other.out], [0, ""]);
  });

  test("away-guard: a permission prompt of a session that is not away is left to the person", () => {
    const other = run(repo(), "PermissionRequest", "Bash", { command: "rm -rf build" }, { session_id: "S2" });
    assert.deepEqual([other.status, other.out], [0, ""]);
  });

  test("away-guard: the hook reads the state of its own session_id", () => {
    const dir = repo();
    writeFileSync(join(dir, ".shark/local/away/S2.json"), JSON.stringify({ on: true, since: "2026-12-10T11:00:00.000Z" }));
    pre(dir, "Bash", { command: "git push" }, { session_id: "S2" });
    assert.equal(logLines(dir, "S2")[0].period, "2026-12-10T11:00:00.000Z");
    assert.throws(() => logLines(dir, SESSION));
  });

  test("away-guard: no session id allows", () => {
    const dir = repo();
    const none = pre(dir, "Bash", { command: "git push" }, { session_id: undefined });
    assert.deepEqual([none.status, none.out], [0, ""]);
  });

  test("away-guard: the env session is used when the input has no session_id", () => {
    const r = pre(repo(), "Bash", { command: "git push" }, { session_id: undefined, env: { CLAUDE_CODE_SESSION_ID: SESSION } });
    assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  });

  test("away-guard: a subagent call with the parent session_id is away", () => {
    const r = pre(repo(), "Bash", { command: "git push" }, { agent_id: "sub1" });
    assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  });
});

describe("PreToolUse", () => {
  test("away on: push family hard denied and logged as queued", () => {
    const dir = repo();
    const r = pre(dir, "Bash", { command: "git push origin next" }, { agent_id: "a1" });
    assert.equal(r.status, 0);
    assert.equal(r.json.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(r.json.hookSpecificOutput.permissionDecisionReason, "Away mode is on: push and publish wait for the owner; queued.");
    const [line] = logLines(dir);
    assert.deepEqual([line.verdict, line.queued, line.by, line.tool, line.agentId, line.period], ["hard-deny", true, "rule", "Bash", "a1", "2026-12-10T10:00:00.000Z"]);
    assert.match(line.input, /git push origin next/);
  });

  test("away exception lifts the push hard deny in the hook, force push stays denied", () => {
    const dir = repo();
    writeFileSync(join(dir, "AGENTS.md"), "## Away mode\n\n| Key | Value |\n| --- | --- |\n| allow | `git push origin next` |\n");
    const ok = pre(dir, "Bash", { command: "git push origin next" });
    assert.deepEqual([ok.status, ok.out], [0, ""]);
    const force = pre(dir, "Bash", { command: "git push origin next --force" });
    assert.equal(force.json.hookSpecificOutput.permissionDecisionReason, "Away mode is on: force push waits for the owner; queued.");
    assert.equal(logLines(dir)[0].queued, true);
  });

  test("the backup row lifts the hard deny for the push of a temp branch only", () => {
    const dir = repo();
    writeFileSync(join(dir, "AGENTS.md"), "## Away mode\n\n| Key | Value |\n| --- | --- |\n| backup | `origin` |\n");
    const ok = pre(dir, "Bash", { command: "git push -u origin temp/D-20261225-0836" });
    assert.deepEqual([ok.status, ok.out], [0, ""]);
    assert.equal(pre(dir, "Bash", { command: "git push origin next" }).json.hookSpecificOutput.permissionDecision, "deny");
  });

  test("away on: plain command passes the guard", () => {
    const dir = repo();
    const r = pre(dir, "Bash", { command: "git status" });
    assert.deepEqual([r.status, r.out], [0, ""]);
    assert.throws(() => logLines(dir));
  });

  test("away on: settings write hard denied", () => {
    const r = pre(repo(), "Edit", { file_path: ".claude/settings.local.json" });
    assert.equal(r.json.hookSpecificOutput.permissionDecisionReason, "Away mode is on: permission settings change only with the owner; queued.");
  });

  test("away on: AskUserQuestion denied with default instruction", () => {
    const dir = repo();
    const r = pre(dir, "AskUserQuestion", { questions: [] });
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /^Away mode is on: the owner cannot answer\./);
    assert.equal(logLines(dir)[0].queued, false);
  });

  test("away off: hook passes every call", () => {
    for (const dir of [repo({ on: false }), repo({ state: JSON.stringify({ on: false }) }), repo({ state: JSON.stringify({ on: true, since: "x", until: "2020-01-01T00:00:00Z" }) })]) {
      for (const [tool, input] of [["Bash", { command: "git push" }], ["AskUserQuestion", {}], ["Edit", { file_path: ".claude/settings.json" }]]) {
        const r = pre(dir, tool, input);
        assert.deepEqual([r.status, r.out], [0, ""], tool);
      }
      assert.throws(() => logLines(dir));
    }
  });

  test("broken state reads off", () => {
    const r = pre(repo({ state: "{broken" }), "Bash", { command: "git push" });
    assert.deepEqual([r.status, r.out], [0, ""]);
    assert.match(r.err, /away\.state_unreadable/);
  });

  test("a hook input that is not JSON exits 0 with no answer", () => {
    const r = spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" });
    assert.deepEqual([r.status, r.stdout], [0, ""]);
  });

  test("away on: secret file call still refused by deny-secrets", () => {
    const dir = repo();
    writeFileSync(join(dir, "AGENTS.md"), "## Secrets\n\n- Never read or write: `.env`. No exception.\n");
    const input = JSON.stringify({ cwd: dir, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: join(dir, ".env") } });
    const secrets = spawnSync("node", [DENY_SECRETS], { input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
    assert.equal(secrets.status, 2);
    const guard = run(dir, "PreToolUse", "Read", { file_path: join(dir, ".env") });
    assert.deepEqual([guard.status, guard.out], [0, ""]);
  });
});

describe("linked worktree", () => {
  function mainWithWorktree() {
    const main = mkdtempSync(join(tmpdir(), "shark-away-main-"));
    const outside = mkdtempSync(join(tmpdir(), "shark-away-wt-"));
    dirs.push(main, outside);
    const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "init");
    const inside = join(main, "wt-inside");
    const apart = join(outside, "wt-apart");
    git("worktree", "add", "-q", inside);
    git("worktree", "add", "-q", apart);
    return { main, inside, apart };
  }

  test("away on in the main checkout: the hook in a linked worktree hard denies", () => {
    const { main, inside, apart } = mainWithWorktree();
    const script = fileURLToPath(new URL("../skills/operator/scripts/away.mjs", import.meta.url));
    const env = { ...process.env, CLAUDE_PROJECT_DIR: "", CLAUDE_CODE_SESSION_ID: SESSION };
    assert.equal(spawnSync("node", [script, "on"], { cwd: main, encoding: "utf8", env }).status, 0);
    for (const wt of [inside, apart]) {
      const r = spawnSync("node", [HOOK], { input: JSON.stringify({ cwd: wt, session_id: SESSION, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push" } }), cwd: wt, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: wt } });
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny", wt);
    }
    assert.equal(logLines(main).length, 2);
    const status = JSON.parse(spawnSync("node", [script, "status", "--json"], { cwd: apart, encoding: "utf8", env }).stdout);
    assert.deepEqual([status.on, status.counts["hard-deny"]], [true, 2]);
  });
});

describe("PermissionRequest", () => {
  test("fallback denies each prompt with reason", () => {
    const dir = repo();
    const r = run(dir, "PermissionRequest", "Bash", { command: "rm -rf build" }, { agent_id: "a2" });
    assert.equal(r.status, 0);
    assert.deepEqual(r.json.hookSpecificOutput, {
      hookEventName: "PermissionRequest",
      decision: {
        behavior: "deny",
        message: "Away mode is on: no judge is loaded, so this call waits for the owner; queued. Continue with other work.",
      },
    });
    const [line] = logLines(dir);
    assert.deepEqual([line.verdict, line.by, line.queued, line.agentId, line.tool], ["deny", "fallback", true, "a2", "Bash"]);
  });

  test("away off: hook passes every call", () => {
    const r = run(repo({ on: false }), "PermissionRequest", "Bash", { command: "rm -rf build" });
    assert.deepEqual([r.status, r.out], [0, ""]);
  });
});

describe("hooks.json", () => {
  const cfg = JSON.parse(readFileSync(fileURLToPath(new URL("./hooks.json", import.meta.url)), "utf8"));
  const entries = (ev) => (cfg.hooks[ev] ?? []).filter((e) => e.hooks.some((h) => h.args?.some((a) => a.endsWith("away-guard.mjs"))));

  test("PreToolUse for all tools and PermissionRequest run the guard once", () => {
    for (const ev of ["PreToolUse", "PermissionRequest"]) {
      assert.equal(entries(ev).length, 1, ev);
      assert.ok([undefined, "", "*"].includes(entries(ev)[0].matcher), ev);
    }
  });

  test("the description names away mode", () => {
    assert.match(cfg.description, /away mode/);
  });
});
