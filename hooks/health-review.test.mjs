import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeAtHandOver, MAX_CHAIN, notice, reviewBase, start } from "./health-review.mjs";

import { main as health } from "../skills/code-health/scripts/health.mjs";

const HOOK = fileURLToPath(new URL("./health-review.mjs", import.meta.url));
const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "health-review-"));
  dirs.push(d);
  return d;
};
process.env.SHARK_HEALTH_STATE_DIR = tmp();
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const SAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = ?", (customer_id,))\n`;
const UNSAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = " + customer_id)\n`;

function agents({ cmd = `\`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\``, budgets = "" } = {}) {
  return `# AGENTS.md\n\n## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | ${cmd} | |\n\n${budgets}`;
}

function repo(agentsText = agents(), dir = tmp()) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, { "src/q.py": SAFE, "README.md": "x\n", ...(agentsText ? { "AGENTS.md": agentsText } : {}) });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

let n = 0;
const sid = () => `s${process.pid}-${n++}`;
const stop = (dir, extra = {}) => ({ session_id: sid(), hook_event_name: "Stop", cwd: dir, stop_hook_active: false, ...extra });
const log = (dir) => readFileSync(join(dir, ".git/shark-health/events.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const budgets = (rows) => `## Quality budgets\n\n| Key | Default |\n| --- | --- |\n${rows}`;

// Owner decision of 2026-11-30: the stop does not run the review. It says what is not reviewed, and the model runs it
// now or later. Before, the stop ran every analyzer (15 s, up to 113 s), and after 3 blocks it was off without a word.
describe("the stale notice at the end of a turn", () => {
  test("a changed source file: what is stale, the command, and that later is allowed", async () => {
    const dir = repo();
    write(dir, { "src/q.py": UNSAFE });
    const text = await notice(stop(dir));
    assert.match(text, /not reviewed[^\n]*1 file \(src\/q\.py\)/);
    assert.match(text, /health\.mjs" review --base [0-9a-f]{7,}/);
    assert.match(text, /later/);
    assert.ok(log(dir).some((e) => e.kind === "stale" && e.files.includes("src/q.py")));
  });

  test("the stop runs no analyzer", async () => {
    const dir = repo(agents({ cmd: "`sh -c 'touch ran.txt' {file}`" }));
    write(dir, { "src/q.py": UNSAFE });
    assert.ok(await notice(stop(dir)));
    assert.throws(() => readFileSync(join(dir, "ran.txt")));
  });

  test("silent: nothing changed, only text changed, not opted in, hook.review off", async () => {
    assert.equal(await notice(stop(repo())), null);
    const text = repo();
    write(text, { "README.md": "changed\n" });
    assert.equal(await notice(stop(text)), null);
    const plain = repo(null);
    write(plain, { "src/q.py": UNSAFE });
    assert.equal(await notice(stop(plain)), null);
    const off = repo(agents({ budgets: budgets("| `hook.review` | `off` |\n") }));
    write(off, { "src/q.py": UNSAFE });
    assert.equal(await notice(stop(off)), null);
  });

  test("silent in the middle of work: a background task or a scheduled wake-up is pending", async () => {
    const dir = repo();
    write(dir, { "src/q.py": UNSAFE });
    const input = stop(dir);
    assert.equal(await notice({ ...input, background_tasks: [{ id: "x" }] }), null);
    assert.equal(await notice({ ...input, session_crons: [{ id: "y" }] }), null);
    assert.ok(await notice({ ...input, background_tasks: [], session_crons: [] }), "then the work ends: it tells");
  });

  test("the same state is told one time; a new edit is told again; a review ends it", async () => {
    const dir = repo();
    write(dir, { "src/q.py": UNSAFE });
    const input = stop(dir);
    assert.ok(await notice(input));
    assert.equal(await notice({ ...input, stop_hook_active: true }), null, "the model said later");
    assert.equal(await notice(input), null, "the next turn, no edit");
    write(dir, { "src/q.py": UNSAFE + "# x\n" });
    assert.ok(await notice(input));
    health(["review"], dir);
    assert.equal(await notice(input), null);
  });

  test(`one turn gets at most ${MAX_CHAIN} notices, and the next turn starts again`, async () => {
    const dir = repo();
    const input = stop(dir);
    let told = 0;
    for (let i = 0; i < MAX_CHAIN + 2; i++) {
      write(dir, { "src/q.py": `${SAFE}# ${i}\n` });
      if (await notice({ ...input, stop_hook_active: i > 0 })) told++;
    }
    assert.equal(told, MAX_CHAIN);
    write(dir, { "src/q.py": `${SAFE}# next turn\n` });
    assert.ok(await notice(input));
  });

  test("work that the agent committed counts: the base is the commit at the session start", async () => {
    const dir = repo();
    const s = sid();
    await start({ session_id: s, hook_event_name: "SessionStart", cwd: dir, source: "startup" });
    write(dir, { "src/q.py": UNSAFE });
    git(dir, "commit", "-qam", "agent commit");
    assert.match(await notice(stop(dir, { session_id: s })), /src\/q\.py/);
  });

  test("a long list of files is cut", async () => {
    const dir = repo();
    write(dir, Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`src/f${i}.py`, SAFE])));
    assert.match(await notice(stop(dir)), /9 files \([^)]*and 4 more\)/);
  });

  test("a generated file is not stale", async () => {
    const dir = repo();
    write(dir, { ".gitattributes": "gen/*.py linguist-generated=true\n", "gen/q.py": UNSAFE });
    assert.equal(await notice(stop(dir)), null);
  });
});

describe("subagents", () => {
  test("SubagentStop tells shark:code-writer and shark:lead-engineer only", async () => {
    const dir = repo();
    write(dir, { "src/q.py": UNSAFE });
    const sub = (agent_type) => stop(dir, { hook_event_name: "SubagentStop", ...(agent_type ? { agent_type } : {}) });
    for (const other of ["Explore", "shark:code-debugger", undefined]) assert.equal(await notice(sub(other)), null);
    assert.ok(await notice(sub("shark:code-writer")));
    assert.ok(await notice(sub("shark:lead-engineer")));
  });
});

describe("multi-repo workspace", () => {
  test("each repository in ## Repositories with its own project file; the command names its folder", async () => {
    const parent = tmp();
    const ws = repo(`# AGENTS.md: demo workspace\n\n## Repositories\n\n| Name | Path | Remote | Role |\n| --- | --- | --- | --- |\n| api | \`../api\` | none | API |\n| web | \`../web\` | none | UI |\n`, join(parent, "ws"));
    const api = repo(agents(), join(parent, "api"));
    const web = repo(null, join(parent, "web"));
    write(api, { "src/q.py": UNSAFE });
    write(web, { "src/q.py": UNSAFE });
    const text = await notice(stop(ws));
    assert.match(text, /cd "[^"]*\/api"/);
    assert.doesNotMatch(text, /\/web"/, "web did not opt in");
    assert.ok(log(api).some((e) => e.kind === "stale"));
  });
});

describe("process", () => {
  test("the hook gives context, never a block, and exits 0", () => {
    const dir = repo();
    write(dir, { "src/q.py": UNSAFE });
    const r = spawnSync("node", [HOOK], { input: JSON.stringify(stop(dir)), encoding: "utf8" });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, undefined);
    assert.equal(out.hookSpecificOutput.hookEventName, "Stop");
    assert.match(out.hookSpecificOutput.additionalContext, /not reviewed/);
    assert.equal(spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" }).status, 0);
    const s = spawnSync("node", [HOOK, "start"], { input: JSON.stringify({ session_id: sid(), hook_event_name: "SessionStart", cwd: dir }), encoding: "utf8" });
    assert.deepEqual([s.status, s.stdout], [0, ""]);
  });

  test("hooks.json: one entry for Stop and SubagentStop, one start, and the push gate", () => {
    const cfg = JSON.parse(readFileSync(fileURLToPath(new URL("./hooks.json", import.meta.url)), "utf8"));
    const names = (ev) => (cfg.hooks[ev] ?? []).flatMap((h) => h.hooks).flatMap((h) => h.args ?? []);
    for (const ev of ["Stop", "SubagentStop"]) assert.equal(names(ev).filter((a) => a.endsWith("health-review.mjs")).length, 1, ev);
    assert.equal(names("SessionStart").filter((a) => a === "start").length, 1);
    assert.equal(names("PreToolUse").filter((a) => a.endsWith("stale-checks.mjs")).length, 1);
  });
});

describe("the review base for other tools", () => {
  // The shark-overdrive pane showed "no new issues" after the agent committed its changes, while the stop review
  // (base: the session start) reported them. `base` prints the session's review base, so a viewer reviews the same
  // range as the stop.
  test("base prints the commit recorded at the session start, also after later commits", async () => {
    const dir = repo();
    const at = git(dir, "rev-parse", "HEAD");
    const input = { session_id: sid(), hook_event_name: "SessionStart", cwd: dir };
    await start(input);
    write(dir, { "src/q.py": UNSAFE });
    git(dir, "commit", "-qam", "later");
    assert.equal(reviewBase(input.session_id, dir), at);
    const r = spawnSync("node", [HOOK, "base"], { input: JSON.stringify({ session_id: input.session_id, cwd: dir }), encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, at);
  });

  test("a session with no recorded base prints nothing", () => {
    const dir = repo();
    assert.equal(reviewBase("never-started", dir), null);
    const r = spawnSync("node", [HOOK, "base"], { input: JSON.stringify({ session_id: "never-started", cwd: dir }), encoding: "utf8" });
    assert.equal(r.stdout, "");
  });
});

// D-20261130-ec07: the Stop hook starts the grade; the rule of one run is in health.mjs startGrade.
describe("the background grade at a hand-over", () => {
  const rows = agents().replace("| `analyze:file`", `| \`analyze:full\` | \`node ${TD}fake-sast.mjs src/q.py\` and \`node ${TD}fake-lizard.mjs src/q.py\` | |\n| \`analyze:file\``);
  const stale = () => {
    const dir = repo(rows);
    health(["grade", "--force"], dir);
    write(dir, { "src/q.py": UNSAFE });
    return dir;
  };
  const roots = async (input) => {
    const seen = [];
    await gradeAtHandOver(input, (project) => (seen.push(project.root), process.pid));
    return seen.length;
  };
  test("the main session ends its turn: one grade of each repository with a stale one", async () => {
    assert.equal(await roots(stop(stale())), 1);
  });
  test("a pending task, a scheduled wake-up, an agent's end: none", async () => {
    assert.equal(await roots(stop(stale(), { background_tasks: [{ id: "a" }] })), 0);
    assert.equal(await roots(stop(stale(), { session_crons: [{ id: "a" }] })), 0);
    assert.equal(await roots(stop(stale(), { hook_event_name: "SubagentStop", agent_type: "shark:code-writer" })), 0);
  });
  test("a stop that gets the review notice goes on, so the grade waits for the next stop", () => {
    const dir = stale();
    const input = stop(dir, { session_id: sid() });
    const call = () => spawnSync("node", [HOOK], { input: JSON.stringify(input), encoding: "utf8", env: process.env });
    assert.match(call().stdout, /not reviewed/);
    assert.notEqual(health(["grade", "--cached"], dir).grade.running, true);
    assert.equal(call().stdout, "");
    const g = health(["grade", "--cached"], dir).grade;
    assert.ok(g === null || g.running === true || g.stale === false);
  });
});
