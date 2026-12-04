import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeAtHandOver } from "./health-review.mjs";
import { gradeAnswer, loadProject, main as health } from "../skills/code-health/scripts/health.mjs";

const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "zone-z3-"));
  dirs.push(d);
  return d;
};
process.env.SHARK_HEALTH_STATE_DIR = tmp();
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const SAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = ?", (customer_id,))\n`;
const OTHER = `def find(db, customer_id):\n    return db.execute("SELECT id FROM c WHERE id = ?", (customer_id,))\n`;
const ROWS = `\`node ${TD}fake-sast.mjs src/q.py\` and \`node ${TD}fake-lizard.mjs src/q.py\``;
const agents = (budgets = "") =>
  `# AGENTS.md\n\n## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:full\` | ${ROWS} | |\n| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n\n${budgets}`;

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

function graded(agentsText = agents()) {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, { "src/q.py": SAFE, "README.md": "x\n", "AGENTS.md": agentsText });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  health(["grade", "--force"], dir);
  return dir;
}

const commit = (dir) => {
  write(dir, { "src/q.py": OTHER });
  git(dir, "commit", "-qam", "change");
  return dir;
};

let n = 0;
const stop = (dir, extra = {}) => ({ session_id: `z3-${process.pid}-${n++}`, hook_event_name: "Stop", cwd: dir, stop_hook_active: false, ...extra });
const starts = async (input) => {
  const seen = [];
  await gradeAtHandOver(input, (project) => (seen.push(project.root), process.pid));
  return seen.length;
};
const BACKGROUND = { background_tasks: [{ id: "b9r6effe7", type: "bash" }] };

describe("a grade of the current state after a commit (zone Z3)", () => {
  test("a commit with a background task still running gets a background grade at the turn end", async () => {
    assert.equal(await starts(stop(commit(graded()), BACKGROUND)), 1);
  });

  test("a commit with a scheduled wake-up gets a background grade at the turn end", async () => {
    assert.equal(await starts(stop(commit(graded()), { session_crons: [{ id: "c1" }] })), 1);
  });

  test("a commit with no background work gets a background grade at the turn end", async () => {
    assert.equal(await starts(stop(commit(graded()))), 1);
  });

  test("a commit seen only at an agent's end starts no grade", async () => {
    assert.equal(await starts(stop(commit(graded()), { hook_event_name: "SubagentStop", agent_type: "shark:code-writer" })), 0);
  });

  test("a grade of the current state starts no other grade, also with background work", async () => {
    const dir = graded();
    assert.equal(await starts(stop(dir)), 0);
    assert.equal(await starts(stop(dir, BACKGROUND)), 0);
  });

  test("hook.grade off starts no grade after a commit", async () => {
    const dir = commit(graded(agents("## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| `hook.grade` | off |\n")));
    assert.equal(await starts(stop(dir)), 0);
  });

  test("a grade older than grade.max_age_min of the same state is not stale", () => {
    const dir = graded();
    const file = join(dir, ".git/shark-health/grade.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    const at = Date.now() - 8 * 3_600_000;
    writeFileSync(file, JSON.stringify({ ...old, at }));
    const g = health(["grade", "--cached"], dir).grade;
    assert.equal(g.stale, false);
    assert.equal(g.at, at);
  });

  test("a commit makes the last grade stale with its old time", () => {
    const dir = graded();
    const before = health(["grade", "--cached"], dir).grade;
    const g = health(["grade", "--cached"], commit(dir)).grade;
    assert.equal(g.stale, true);
    assert.equal(g.at, before.at);
  });
});

const events = (dir) =>
  readFileSync(join(dir, ".git/shark-health/events.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.event.startsWith("grade-"));

describe("the owner answer about the grade and the log of the hand-over", () => {
  test("a start with work pending logs grade-start with its reason", async () => {
    const dir = commit(graded());
    await gradeAtHandOver(stop(dir, BACKGROUND), () => process.pid);
    const [first] = events(dir);
    assert.deepEqual([first.event, first.reason, first.waiting], ["grade-start", "stale", true]);
  });

  test("an off row logs grade-skip with the reason off", async () => {
    const dir = commit(graded(agents("## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| `hook.grade` | off |\n")));
    await gradeAtHandOver(stop(dir), () => process.pid);
    assert.deepEqual(events(dir).map((e) => [e.event, e.reason]), [["grade-skip", "off"]]);
  });

  test("gradeAnswer names the grade, its time, stale and running with its start, and the reason of no start", () => {
    const dir = graded();
    const now = gradeAnswer(loadProject(dir));
    assert.deepEqual([now.stale, now.running, now.since, now.skip], [false, false, null, "current"]);
    assert.equal(typeof now.at, "number");
    assert.equal(gradeAnswer(loadProject(commit(dir))).skip, null);
  });

  test("the state command gives the three owner answers in one call", () => {
    const { state } = health(["state", "--json"], graded());
    assert.deepEqual(Object.keys(state), ["tests", "review", "grade"]);
    assert.equal(state.grade.stale, false);
    assert.equal(state.review.status, "clean");
  });
});
