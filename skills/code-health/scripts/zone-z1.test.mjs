import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProject, main, recordTestRun, testFacts } from "./health.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, args, input) => execFileSync("git", args, { cwd, encoding: "utf8", input }).trim();

const GATE = "node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs";
const LOCAL = `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`gate:fast\` | \`${GATE}\` and \`claude plugin test mods/shark-overdrive\` | |\n`;
const GREEN = (n) => `ℹ tests ${n}\nℹ suites 0\nℹ pass ${n}\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 316703\n`;
const FULL_RUN = `${GATE} 2>&1 | tail -8`;
const REORDERED_RUN = "node --test skills/*/scripts/*.test.mjs hooks/*.test.mjs 2>&1 | tail -8";

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "zone-z1-"));
  dirs.push(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@example.com"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  write(dir, {
    "AGENTS.md": "# AGENTS.md: demo\n\n## Invariants\n",
    "AGENTS.local.md": LOCAL,
    "hooks/a.mjs": "export const a = 1;\n",
    "hooks/a.test.mjs": "import './a.mjs';\n",
    "skills/x/scripts/b.mjs": "export const b = 2;\n",
    "skills/x/scripts/b.test.mjs": "import './b.mjs';\n",
    ".shark/tasks.jsonl": "{}\n",
  });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

const facts = (dir) => testFacts(loadProject(dir));
const shown = (dir) => main(["grade", "--cached"], dir).grade;

describe("zone Z1: a green gate run stays fresh until a source file changes", () => {
  test("a green run of the gate row as written makes the tests green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok", ms: 316703 });
    assert.equal(facts(dir).state, "green");
  });

  test("a green run of the gate paths in another order makes the tests green", () => {
    const dir = repo();
    recordTestRun(dir, REORDERED_RUN, GREEN(1228), { exit: "ok", ms: 316703 });
    assert.equal(facts(dir).state, "green");
  });

  test("a commit with a heredoc message keeps a green gate run green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    write(dir, { "hooks/a.mjs": "export const a = 3;\n" });
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    git(dir, ["add", "-A"]);
    const message = `feat(hooks): name the open tasks\n\nRan ${GATE}: 1228 pass.\n`;
    git(dir, ["commit", "-q", "-F", "-"], message);
    const command = `git add -A && git commit -F - <<'EOF'\n${message}EOF`;
    recordTestRun(dir, command, "[main 8a743e1] feat(hooks): name the open tasks\n 1 file changed, 1 insertion(+)\n", { exit: "ok" });
    assert.equal(facts(dir).state, "green");
  });

  test("a commit of only a non-source file keeps a green gate run green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    write(dir, { ".shark/tasks.jsonl": "{}\n{\"op\":\"add\"}\n" });
    git(dir, ["add", ".shark/tasks.jsonl"]);
    git(dir, ["commit", "-q", "-m", "docs(handoff): record two defects"]);
    assert.equal(facts(dir).state, "green");
  });

  test("an edit of a non-source file keeps a green gate run green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    write(dir, { ".shark/tasks.jsonl": "{}\n{\"op\":\"done\"}\n" });
    assert.equal(facts(dir).state, "green");
  });

  test("a review against HEAD keeps a green gate run green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    main(["review", "--base", "HEAD"], dir);
    assert.equal(facts(dir).state, "green");
  });

  test("a grade shows a green step of the gate row as green with a partial verdict", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    const g = main(["grade", "--force"], dir).grade;
    assert.deepEqual([g.tests.state, g.tests.verdict, shown(dir).tests.state], ["green", "partial", "green"]);
  });

  test("a later green run of one test file keeps the gate run green", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    recordTestRun(dir, "node --test hooks/a.test.mjs", GREEN(3), { exit: "ok" });
    const g = main(["grade", "--force"], dir).grade;
    assert.deepEqual([facts(dir).state, g.tests.state, g.tests.verdict], ["green", "green", "partial"]);
  });

  test("an edit of a source file makes a green gate run stale", () => {
    const dir = repo();
    recordTestRun(dir, FULL_RUN, GREEN(1228), { exit: "ok" });
    write(dir, { "hooks/a.mjs": "export const a = 4;\n" });
    assert.equal(facts(dir).state, "stale");
  });

  test("a green run of one test file alone leaves the tests stale", () => {
    const dir = repo();
    recordTestRun(dir, "node --test hooks/a.test.mjs", GREEN(3), { exit: "ok" });
    assert.equal(facts(dir).state, "stale");
  });
});
