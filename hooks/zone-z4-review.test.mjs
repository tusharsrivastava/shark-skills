import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProject, main as health, recordTestRun, reviewAnswer, reviewStatus, testFacts } from "../skills/code-health/scripts/health.mjs";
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

describe("zone Z4: review state twins", () => {
  test("a review against the session base satisfies the commit gate at HEAD", () => {
    const { dir, base } = session();
    review(dir, base);
    assert.deepEqual(staleAt(dir, "HEAD"), []);
  });

  test("a review against HEAD satisfies the stop notice at the session base for a file that no session commit changed", () => {
    const { dir, base } = session();
    review(dir, "HEAD");
    assert.deepEqual(staleAt(dir, "HEAD"), []);
    assert.ok(!staleAt(dir, base).includes("src/b.py"), `stale at the session base: ${staleAt(dir, base)}`);
  });

  test("a file reviewed against HEAD and then committed is not stale at the session base", () => {
    const { dir, base } = session();
    review(dir, base);
    write(dir, { "src/b.py": `${SAFE}# b2\n` });
    review(dir, "HEAD");
    git(dir, "commit", "-qam", "b");
    assert.ok(!staleAt(dir, base).includes("src/b.py"), `stale at the session base: ${staleAt(dir, base)}`);
  });

  test("an edit of a JSON file that no row names keeps the reviewed source files reviewed", () => {
    const { dir, base } = session();
    review(dir, base);
    write(dir, { "src/data.json": '{"x":1}\n' });
    assert.deepEqual(staleAt(dir, "HEAD"), []);
  });
});

describe("zone Z4: one answer for the review state", () => {
  test("the stop notice base and the commit gate base give the same review answer for each file that both bases hold", () => {
    const { dir, base } = session();
    review(dir, "HEAD");
    const atHead = new Set(reviewStatus(loadProject(dir), "HEAD").files);
    assert.deepEqual(staleAt(dir, base).filter((f) => atHead.has(f)), staleAt(dir, "HEAD"));
  });
});

describe("zone Z4: one owner of the review state", () => {
  const source = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");

  test("the push gate and the commit gate use the same owner function, and the stop notice too", () => {
    const gates = source("./stale-checks.mjs");
    assert.match(gates, /reviewParts\(h, project, "commit"/);
    assert.match(gates, /reviewParts\(h, project, scope, pushed/);
    assert.match(gates, /h\.reviewAnswer\(project, scope/);
    assert.match(source("./health-review.mjs"), /h\.reviewAnswer\(project, "session"/);
    for (const name of ["./stale-checks.mjs", "./health-review.mjs"]) assert.doesNotMatch(source(name), /reviewStatus|@\{upstream\}/, name);
  });

  test("the owner names the base it used and a reason for each stale file", () => {
    const { dir, base } = session();
    review(dir, base);
    write(dir, { "src/b.py": `${SAFE}# b3\n` });
    const answer = reviewAnswer(loadProject(dir), "session", { sessionBase: base });
    assert.equal(answer.base, base);
    assert.deepEqual(answer.stale, ["src/b.py"]);
    assert.deepEqual(answer.reasons, { "src/b.py": "edited" });
    assert.equal(reviewAnswer(loadProject(dir), "commit").base, git(dir, "rev-parse", "HEAD"));
  });
});
