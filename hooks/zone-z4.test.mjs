import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProject, main as health, recordStagedRun, recordTestRun, reviewStatus, stagedFingerprint, testAnswer, testFacts } from "../skills/code-health/scripts/health.mjs";
import { decide } from "./stale-checks.mjs";

const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const SAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = ?", (x,))\n`;
const AGENTS = [
  "## Commands",
  "",
  "| Key | Command | Note |",
  "| --- | --- | --- |",
  `| \`gate:fast\` | \`node --test src/\` | |`,
  `| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |`,
  "",
].join("\n");

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** A repository with a session base commit, one more commit that changes only a.py, and an edit of b.py. */
function session() {
  const dir = mkdtempSync(join(tmpdir(), "zone-z4-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": AGENTS, "src/a.py": SAFE, "src/b.py": SAFE, "src/data.json": "{}\n", "src/q.test.mjs": 'import { test } from "node:test";\ntest("q", () => {});\n' });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const base = git(dir, "rev-parse", "HEAD");
  write(dir, { "src/a.py": `${SAFE}# a\n` });
  git(dir, "commit", "-qam", "a");
  write(dir, { "src/b.py": `${SAFE}# b\n` });
  return { dir, base };
}

const staleAt = (dir, base) => reviewStatus(loadProject(dir), base).review.stale;
const call = (dir, command) => ({ tool_name: "Bash", tool_input: { command }, cwd: dir });
const quiet = (fn) => {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return fn();
  } finally {
    process.stdout.write = write;
  }
};
const review = (dir, base) => quiet(() => health(["review", "--base", base], dir));

describe("zone Z4: test state twins", () => {
  test("a background run of the gate row after a green run keeps the code green", () => {
    const { dir } = session();
    recordTestRun(dir, "node --test src/", "ℹ pass 1\nℹ fail 0\n", { exit: "ok" });
    assert.equal(testFacts(loadProject(dir)).state, "green");
    recordTestRun(dir, "node --test src/", "Command running in background with ID: b1", { exit: null });
    assert.equal(testFacts(loadProject(dir)).state, "green");
  });

  test("the commit gate does not say no test run after a gate run whose output went to a file", async () => {
    const { dir, base } = session();
    review(dir, base);
    recordTestRun(dir, "node --test src/ > out.txt 2>&1; echo $?", "0\n", { exit: "ok" });
    const answer = await decide(call(dir, "git commit -qam b"));
    assert.doesNotMatch(answer?.reason ?? "", /no test run since the last edit/);
  });

  // Seen 2026-12-03 after a push: verify-staged ran the gate on the staged part, the commit made it the working code,
  // and the pane said stale (notGate) while the commit gate said green for the same code.
  test("a green gate run on the staged part counts for the working code when the commit made them the same", () => {
    const { dir } = session();
    git(dir, "add", "-A");
    const project = loadProject(dir);
    recordTestRun(dir, "node --test src/q.test.mjs", "ℹ pass 1\nℹ fail 0\n", { exit: "ok" });
    recordStagedRun(project, { code: stagedFingerprint(project), command: "node --test src/", output: "ℹ pass 1\nℹ fail 0\n", exit: 0, dir });
    git(dir, "commit", "-qm", "b");
    const working = testAnswer(loadProject(dir));
    const staged = testAnswer(loadProject(dir), "staged");
    assert.deepEqual([working.state, working.coverage], [staged.state, staged.coverage]);
    assert.equal(working.state, "green");
  });

  test("a gate run whose output went to a file and that exited 0 makes the code green", () => {
    const { dir } = session();
    recordTestRun(dir, "node --test src/ > out.txt 2>&1", "", { exit: "ok" });
    assert.equal(testFacts(loadProject(dir)).state, "green");
  });
});

describe("zone Z4: scopes", () => {
  test("a test run and a review in a linked worktree leave the records of the main tree unchanged", () => {
    const { dir, base } = session();
    git(dir, "commit", "-qam", "b");
    const wt = join(dir, ".wt");
    write(dir, { ".git/info/exclude": ".wt/\nout.txt\n" });
    git(dir, "worktree", "add", "-q", "--detach", wt);
    const record = (name) => join(dir, ".git", "shark-health", name);
    const before = ["tests.json", "reviewed.json"].map((n) => (existsSync(record(n)) ? readFileSync(record(n), "utf8") : null));
    write(wt, { "src/a.py": `${SAFE}# wt\n` });
    review(wt, base);
    recordTestRun(wt, "node --test src/", "ℹ pass 1\nℹ fail 1\n", { exit: "failed" });
    const now = ["tests.json", "reviewed.json"].map((n) => (existsSync(record(n)) ? readFileSync(record(n), "utf8") : null));
    assert.deepEqual(now, before);
    assert.ok(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "shark-health", "tests.json")));
  });

  test("a review in the main tree leaves the review state of a linked worktree unchanged", () => {
    const { dir, base } = session();
    git(dir, "commit", "-qam", "b");
    const wt = join(dir, ".wt");
    write(dir, { ".git/info/exclude": ".wt/\n" });
    git(dir, "worktree", "add", "-q", "--detach", wt);
    write(wt, { "src/a.py": `${SAFE}# wt\n` });
    const before = staleAt(wt, "HEAD");
    write(dir, { "src/a.py": `${SAFE}# wt\n` });
    review(dir, base);
    assert.deepEqual(staleAt(wt, "HEAD"), before);
  });
});

describe("zone Z4: one answer for each fact", () => {
  test("the test facts, the grade and the commit gate give the same reason for one narrowed green run", async () => {
    const { dir, base } = session();
    review(dir, base);
    recordTestRun(dir, "node --test src/q.test.mjs", "ℹ pass 1\nℹ fail 0\n", { exit: "ok" });
    const facts = testFacts(loadProject(dir));
    const shown = quiet(() => health(["grade", "--force"], dir)).grade.tests;
    const answer = await decide(call(dir, "git commit -qam b"));
    assert.deepEqual([facts.notGate, shown.notGate, /no test run since the last edit/.test(answer?.reason ?? "")], [true, true, false]);
  });
});
