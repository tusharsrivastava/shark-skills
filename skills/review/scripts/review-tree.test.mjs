import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { changedFiles } from "./review-gate.mjs";
import { create, remove } from "./review-tree.mjs";
import { splitChanges } from "./test-bite.mjs";
import { testBite } from "./test-bite.mjs";

const GIT = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always"];
const SCRIPT = join(dirname(new URL(import.meta.url).pathname), "review-tree.mjs");
const made = [];

after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function run(...args) {
  const r = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "review-tree-"));
  made.push(dir);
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

  test("uncommitted symbolic links keep their relative targets, and binary files stay byte-equal", () => {
    const { dir } = repo();
    symlinkSync("price.txt", join(dir, "current.txt"));
    symlinkSync("tests", join(dir, "linked-tests"));
    const bytes = Buffer.from([0, 255, 1, 254, 10, 13, 0]);
    writeFileSync(join(dir, "logo.bin"), bytes);
    const tree = create(dir, { id: "links" });
    try {
      assert.equal(readlinkSync(join(tree.path, "current.txt")), "price.txt");
      assert.equal(readlinkSync(join(tree.path, "linked-tests")), "tests");
      const blob = spawnSync("git", ["cat-file", "-p", "HEAD:current.txt"], { cwd: tree.path, encoding: "utf8" }).stdout;
      assert.equal(blob, "price.txt");
      assert.deepEqual(readFileSync(join(tree.path, "logo.bin")), bytes);
    } finally {
      remove(dir, tree.path);
    }
  });

  test("a repository whose .git is read-only still gets a review tree, with its branches", () => {
    const { dir, git } = repo();
    git("checkout", "-qb", "change");
    writeFileSync(join(dir, "price.txt"), "rounding=half-up\n");
    git("commit", "-qam", "change");
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "new.txt"), "uncommitted\n");
    const lock = (mode) => spawnSync("chmod", ["-R", mode, join(dir, ".git")]);
    lock("a-w");
    let tree;
    try {
      tree = create(dir, { id: "ro" });
      assert.equal(tree.snapshot, true);
      const changed = (range) => spawnSync("git", ["diff", "--name-only", range], { cwd: tree.path, encoding: "utf8" }).stdout.trim();
      assert.equal(changed("main...HEAD"), "new.txt");
      assert.equal(changed("main...change"), "price.txt");
    } finally {
      lock("u+w");
      if (tree) remove(dir, tree.path);
    }
    assert.equal(git("status", "--porcelain"), "?? new.txt");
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

describe("git paths with non-ASCII characters", () => {
  test("an uncommitted file with an accent in its name reaches the review tree", () => {
    const { dir } = repo();
    writeFileSync(join(dir, "café.md"), "x\n");
    const tree = create(dir, {});
    try {
      assert.equal(readFileSync(join(tree.path, "café.md"), "utf8"), "x\n");
    } finally {
      remove(dir, tree.path);
    }
  });

  test("splitChanges and changedFiles name a committed file with an accent by its real name", () => {
    const { dir, git } = repo();
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "café.test.js"), "t\n");
    writeFileSync(join(dir, "résumé.md"), "r\n");
    git("add", "-A");
    git("commit", "-qm", "accents");
    assert.deepEqual(splitChanges(dir, base, "HEAD").tests, ["café.test.js"]);
    assert.deepEqual(changedFiles(dir, base).sort(), ["café.test.js", "résumé.md"]);
  });
});

describe("remove", () => {
  function victim() {
    const dir = mkdtempSync(join(tmpdir(), "review-victim-"));
    made.push(dir);
    mkdirSync(join(dir, "project", "src"), { recursive: true });
    writeFileSync(join(dir, "project", "important.txt"), "keep\n");
    writeFileSync(join(dir, "project", "src", "a.js"), "a\n");
    writeFileSync(join(dir, "sibling.txt"), "keep\n");
    return dir;
  }
  const kept = (dir) => existsSync(join(dir, "project", "important.txt")) && existsSync(join(dir, "sibling.txt"));

  test("a project folder, a source folder, the folder itself and its parent are refused and nothing is deleted", () => {
    const dir = victim();
    for (const target of [join(dir, "project"), join(dir, "project", "src"), join(dir, "project", "tree"), dir, dirname(dir)]) {
      const r = run("remove", target);
      assert.equal(r.status, 2, `${target}: ${r.out}`);
      assert.match(r.out, /not a review tree/);
    }
    assert.equal(kept(dir), true);
  });

  test("a relative path and a dot are refused", () => {
    const dir = victim();
    const r = spawnSync("node", [SCRIPT, "remove", "."], { cwd: join(dir, "project", "src"), encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.equal(run("remove", "project/src").status, 2);
    assert.equal(kept(dir), true);
  });

  test("a folder with the right name and no marker is refused, and a real tree is removed with its marker", () => {
    const fake = mkdtempSync(join(tmpdir(), "review-abc-"));
    made.push(fake);
    mkdirSync(join(fake, "tree"));
    writeFileSync(join(fake, "other.txt"), "keep\n");
    assert.equal(run("remove", join(fake, "tree")).status, 2);
    assert.equal(existsSync(join(fake, "other.txt")), true);
    const { dir } = repo();
    const tree = create(dir, {});
    const r = run("remove", tree.path);
    assert.equal(r.status, 0, r.out);
    assert.equal(existsSync(dirname(tree.path)), false);
  });
});

describe("a create that throws", () => {
  // Round 2 lane 3 N2 (round 1 N3): the temporary folder and its marker stayed after a later step threw.
  test("removes its temporary folder", () => {
    const { dir } = repo();
    const scratch = mkdtempSync(join(tmpdir(), "review-tree-scratch-"));
    made.push(scratch);
    const before = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    try {
      assert.throws(() => create(dir, { head: "no-such-ref" }));
      assert.deepEqual(readdirSync(scratch), []);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
  });
});

describe("entries that are not plain files", () => {
  test("a submodule with uncommitted work is skipped with a clear line, and the tree is made", () => {
    const sub = repo();
    const { dir, git } = repo();
    git("submodule", "add", "-q", sub.dir, "vendor/sub");
    git("commit", "-qm", "sub");
    writeFileSync(join(dir, "vendor", "sub", "price.txt"), "changed\n");
    writeFileSync(join(dir, "own.txt"), "own\n");
    const tree = create(dir, {});
    try {
      assert.deepEqual(tree.skipped.map((s) => s.path), ["vendor/sub"]);
      assert.match(tree.skipped[0].reason, /submodule/);
      assert.equal(readFileSync(join(tree.path, "own.txt"), "utf8"), "own\n");
    } finally {
      remove(dir, tree.path);
    }
  });

  test("a tracked file that became a symbolic link is copied as a link", () => {
    const { dir } = repo();
    rmSync(join(dir, "old.txt"));
    symlinkSync("price.txt", join(dir, "old.txt"));
    const tree = create(dir, {});
    try {
      assert.equal(readlinkSync(join(tree.path, "old.txt")), "price.txt");
    } finally {
      remove(dir, tree.path);
    }
  });

  test("a tracked symbolic link that became a file is copied as a file, and its old target stays", () => {
    const { dir, git } = repo();
    rmSync(join(dir, "old.txt"));
    symlinkSync("price.txt", join(dir, "old.txt"));
    git("add", "-A");
    git("commit", "-qm", "link");
    rmSync(join(dir, "old.txt"));
    writeFileSync(join(dir, "old.txt"), "plain\n");
    const tree = create(dir, {});
    try {
      assert.equal(readFileSync(join(tree.path, "old.txt"), "utf8"), "plain\n");
      assert.equal(readFileSync(join(tree.path, "price.txt"), "utf8"), "rounding=half-even\n");
    } finally {
      remove(dir, tree.path);
    }
  });
});

describe("the rows of this machine", () => {
  test("only the LOCAL_FILES reach the tree, never the other files of .shark/local", () => {
    const { dir } = repo();
    mkdirSync(join(dir, ".shark", "local"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".shark/local/\nAGENTS.local.md\n");
    writeFileSync(join(dir, ".shark", "local", "AGENTS.md"), "rows\n");
    writeFileSync(join(dir, ".shark", "local", "pr.md"), "pointer\n");
    writeFileSync(join(dir, "AGENTS.local.md"), "more rows\n");
    const tree = create(dir, {});
    try {
      assert.equal(readFileSync(join(tree.path, ".shark", "local", "AGENTS.md"), "utf8"), "rows\n");
      assert.equal(readFileSync(join(tree.path, "AGENTS.local.md"), "utf8"), "more rows\n");
      assert.equal(existsSync(join(tree.path, ".shark", "local", "pr.md")), false);
      assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: tree.path, encoding: "utf8" }).stdout, "");
    } finally {
      remove(dir, tree.path);
    }
  });
});
