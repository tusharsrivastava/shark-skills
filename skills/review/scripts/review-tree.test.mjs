import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { changedFiles } from "./review-gate.mjs";
import { create, remove } from "./review-tree.mjs";
import { testBite } from "./test-bite.mjs";

const GIT = ["-c", "user.name=t", "-c", "user.email=t@t"];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "review-tree-"));
  const git = (...args) => {
    const r = spawnSync("git", [...GIT, ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "price.txt"), "rounding=half-even\n");
  writeFileSync(join(dir, "old.txt"), "old\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { dir, git };
}

describe("create", () => {
  test("a tree with uncommitted work gets one snapshot commit, and the user tree stays as it was", () => {
    const { dir, git } = repo();
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "price.txt"), "rounding=half-up\n");
    writeFileSync(join(dir, "tests", "test_new.txt"), "new test\n");
    rmSync(join(dir, "old.txt"));
    const before = git("status", "--porcelain");
    const tree = create(dir, { id: "t1" });
    try {
      assert.equal(tree.snapshot, true);
      assert.notEqual(tree.head, base);
      const changed = spawnSync("git", ["diff", "--name-status", `${base}...HEAD`], { cwd: tree.path, encoding: "utf8" }).stdout;
      assert.match(changed, /M\tprice\.txt/);
      assert.match(changed, /A\ttests\/test_new\.txt/);
      assert.match(changed, /D\told\.txt/);
      assert.equal(git("status", "--porcelain"), before);
      assert.equal(git("rev-parse", "HEAD"), base);
      assert.equal(git("branch", "--show-current"), "main");
    } finally {
      remove(dir, tree.path);
    }
  });

  test("a clean tree gets no commit, and two trees of one repository can exist together", () => {
    const { dir, git } = repo();
    const a = create(dir, {});
    const b = create(dir, {});
    try {
      assert.equal(a.snapshot, false);
      assert.equal(a.head, git("rev-parse", "HEAD"));
      assert.notEqual(a.path, b.path);
    } finally {
      remove(dir, a.path);
      remove(dir, b.path);
    }
    assert.equal(existsSync(a.path), false);
    assert.equal(git("worktree", "list").split("\n").length, 1);
  });

  test("test-bite and the gate see the uncommitted files of the review tree", () => {
    const { dir, git } = repo();
    writeFileSync(
      join(dir, "runner.mjs"),
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [junit, f] = process.argv.slice(2);
const [, name, target, text] = /^(.+?): (\\S+) contains (.+)$/.exec(readFileSync(f, "utf8").trim());
const ok = existsSync(target) && readFileSync(target, "utf8").includes(text);
writeFileSync(junit, '<testsuite><testcase classname="' + f + '" name="' + name + '">' + (ok ? "" : "<failure/>") + "</testcase></testsuite>");
`,
    );
    git("add", "-A");
    git("commit", "-qm", "runner");
    writeFileSync(join(dir, "price.txt"), "rounding=half-up\n");
    writeFileSync(join(dir, "tests", "test_new.txt"), "uses half up: price.txt contains half-up\n");
    const tree = create(dir, { link: [] });
    try {
      const { rows, tests } = testBite({ root: tree.path, base: "HEAD~1", cmd: "node runner.mjs {junit} {files}" });
      assert.deepEqual(tests, ["tests/test_new.txt"]);
      assert.deepEqual(rows.map((r) => r.verdict), ["bites"]);
      assert.deepEqual(changedFiles(tree.path, "HEAD~1").sort(), ["price.txt", "tests/test_new.txt"]);
    } finally {
      remove(dir, tree.path);
    }
  });
});
