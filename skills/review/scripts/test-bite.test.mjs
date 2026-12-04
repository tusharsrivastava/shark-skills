import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { compare, EXIT, junitOutcomes, summarize, testBite } from "./test-bite.mjs";

// A fake test runner: each line of a test file is "<case name>: <file> contains <text>". It writes a JUnit report.
const RUNNER = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [junit, ...files] = process.argv.slice(2);
let xml = "<testsuite>";
for (const f of files) {
  for (const line of readFileSync(f, "utf8").split("\\n").filter(Boolean)) {
    const [, name, target, text] = /^(.+?): (\\S+) contains (.+)$/.exec(line);
    const ok = existsSync(target) && readFileSync(target, "utf8").includes(text);
    xml += '<testcase classname="' + f + '" name="' + name + '">' + (ok ? "" : "<failure/>") + "</testcase>";
  }
}
writeFileSync(junit, xml + "</testsuite>");
`;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "test-bite-"));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "runner.mjs"), RUNNER);
  writeFileSync(join(dir, "price.txt"), "rounding=half-even\n");
  writeFileSync(join(dir, "tests", "test_old.txt"), "price file exists: price.txt contains rounding\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  return { dir, git };
}

const CMD = "node runner.mjs {junit} {files}";

describe("compare", () => {
  test("a new case bites, is hollow, or fails at the head; an old case is skipped", () => {
    const m = (o) => new Map(Object.entries(o));
    const rows = compare({
      head: m({ "a::old": "passed", "a::bite": "passed", "a::hollow": "passed", "a::red": "failed" }),
      without: m({ "a::old": "passed", "a::bite": "failed", "a::hollow": "passed", "a::red": "failed" }),
      base: m({ "a::old": "passed" }),
    });
    assert.deepEqual(rows, [
      { key: "a::bite", verdict: "bites" },
      { key: "a::hollow", verdict: "hollow" },
      { key: "a::red", verdict: "fails at head" },
    ]);
  });

  test("junitOutcomes keys by class name, and one failed run fails the case", () => {
    const xml = '<testcase classname="t" name="x[1]"/><testcase classname="t" name="y"><error/></testcase><testcase classname="t" name="y"/>';
    assert.deepEqual([...junitOutcomes(xml)], [["t::x[1]", "passed"], ["t::y", "failed"]]);
  });
});

describe("summarize", () => {
  const rows = (...verdicts) => verdicts.map((verdict, i) => ({ key: `a::${i}`, verdict }));

  test("every new case skipped is not a bite: no runnable new tests", () => {
    const r = summarize(rows("skipped", "skipped"));
    assert.equal(r.code, EXIT.NO_RUNNABLE);
    assert.match(r.line, /Test bite: no runnable new tests/);
    assert.doesNotMatch(r.line, /Test bite: bites/);
  });

  test("some cases bite and some are skipped: bites, and the skipped count is named", () => {
    const r = summarize(rows("bites", "skipped"));
    assert.equal(r.code, EXIT.BITES);
    assert.match(r.line, /Test bite: bites: 1 of 2.*1 skipped/);
  });

  test("a hollow case or a case that fails at the head is exit 1", () => {
    assert.equal(summarize(rows("bites", "hollow")).code, EXIT.HOLLOW);
    assert.match(summarize(rows("fails at head")).line, /Test bite: fails at head/);
  });
});

describe("testBite", () => {
  test("a test-support file stays at the head, so a test that checks only the fixture is hollow", () => {
    const { dir, git } = repo();
    git("checkout", "-qb", "change");
    writeFileSync(join(dir, "price.txt"), "rounding=half-even\n# a comment\n");
    writeFileSync(join(dir, "conftest.py"), "fixture=yes\n");
    writeFileSync(join(dir, "tests", "test_new.txt"), "fixture exists: conftest.py contains fixture\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "change");
    const { rows, prod, support } = testBite({ root: dir, base: "main", cmd: CMD });
    assert.deepEqual(rows.map((r) => r.verdict), ["hollow"]);
    assert.deepEqual(prod.map((f) => f.path), ["price.txt"]);
    assert.deepEqual(support, ["conftest.py"]);
  });


  test("finds the hollow new test and the one that bites, and leaves the tree as it was", () => {
    const { dir, git } = repo();
    git("checkout", "-qb", "change");
    writeFileSync(join(dir, "price.txt"), "rounding=half-up\n");
    writeFileSync(
      join(dir, "tests", "test_new.txt"),
      "uses half up: price.txt contains half-up\nstill has a rounding key: price.txt contains rounding=\n",
    );
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "change");
    const { rows } = testBite({ root: dir, base: "main", cmd: CMD });
    assert.deepEqual(
      rows.map((r) => [r.key.split("::")[1], r.verdict]),
      [
        ["uses half up", "bites"],
        ["still has a rounding key", "hollow"],
      ],
    );
    const status = spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout;
    assert.equal(status, "");
    const trees = spawnSync("git", ["worktree", "list"], { cwd: dir, encoding: "utf8" }).stdout.trim().split("\n");
    assert.equal(trees.length, 1);
  });

  test("a change with no new test case gives no rows", () => {
    const { dir, git } = repo();
    git("checkout", "-qb", "change");
    writeFileSync(join(dir, "price.txt"), "rounding=half-up\n");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "change");
    assert.deepEqual(testBite({ root: dir, base: "main", cmd: CMD }).rows, []);
  });

  test("an added production file is removed in the run without the change", () => {
    const { dir, git } = repo();
    git("checkout", "-qb", "change");
    writeFileSync(join(dir, "cap.txt"), "cap=50\n");
    writeFileSync(join(dir, "tests", "test_cap.txt"), "caps at fifty: cap.txt contains cap=50\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "change");
    const { rows } = testBite({ root: dir, base: "main", cmd: CMD });
    assert.deepEqual(rows.map((r) => r.verdict), ["bites"]);
  });
});
