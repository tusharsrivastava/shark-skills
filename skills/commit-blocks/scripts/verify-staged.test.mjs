import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { recordTestRun } from "../../code-health/scripts/health.mjs";

const SCRIPT = fileURLToPath(new URL("./verify-staged.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
const PASS = 'import { test } from "node:test";\ntest("a", () => {});\n';
const NEEDS_READY = 'import { test } from "node:test";\nimport { existsSync } from "node:fs";\ntest("a", () => { if (!existsSync("ready")) throw new Error("not up"); });\n';
function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "verify-staged-")));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "a.mjs": "export const a = 1;\n", "a.test.mjs": PASS });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}
const run = (dir, ...args) => spawnSync("node", [SCRIPT, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
const record = (dir) => {
  const file = join(dir, ".git", "shark-health", "staged-tests.json");
  return existsSync(file) ? Object.values(JSON.parse(readFileSync(file, "utf8"))).map((r) => r.state) : [];
};

describe("verify-staged", () => {
  test("runs the command on the staged part only, and leaves the folder, the index and the worktrees as they were", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n", "new.mjs": "export const n = 1;\n", "not-staged.mjs": "x\n" });
    git(dir, "add", "a.mjs", "new.mjs");
    write(dir, { "a.mjs": "export const a = 3;\n" });
    const before = git(dir, "status", "--porcelain");
    const r = run(dir, "cat a.mjs && ls && node --test");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /a = 2/);
    assert.match(r.stdout, /new\.mjs/);
    assert.doesNotMatch(r.stdout, /not-staged/);
    assert.equal(git(dir, "status", "--porcelain"), before);
    assert.equal(git(dir, "worktree", "list").split("\n").length, 1);
    assert.deepEqual(record(dir), ["green"]);
  });
  test("the run removes its own worktree only: another linked worktree whose folder is away keeps its git data", () => {
    const dir = repo();
    const other = `${dir}-other`;
    dirs.push(other, `${other}-away`);
    git(dir, "worktree", "add", "-q", "--detach", other);
    renameSync(other, `${other}-away`); // for example a disk that is not mounted
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    assert.equal(run(dir, "node --test").status, 0);
    renameSync(`${other}-away`, other);
    assert.equal(git(other, "status", "--short"), "", "the linked worktree still works");
    assert.deepEqual(record(dir), ["green"]);
  });
  test("a failing command: its exit code, a red record, and no worktree left", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": PASS.replace("{}", '{ throw new Error("x"); }') });
    git(dir, "add", "-A");
    assert.equal(run(dir, "node --test").status, 1);
    assert.deepEqual(record(dir), ["red"]);
    assert.equal(git(dir, "worktree", "list").split("\n").length, 1);
  });
  test("a narrower green run does not hide the red run: the part stays red, and the text names the red command", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": PASS.replace("{}", '{ throw new Error("x"); }'), "b.test.mjs": PASS });
    git(dir, "add", "-A");
    assert.equal(run(dir, "node --test").status, 1);
    const narrower = run(dir, "node --test b.test.mjs");
    assert.equal(narrower.status, 0);
    assert.match(narrower.stdout, /the staged part is red \(red: node --test\)\.$/m);
    assert.deepEqual(record(dir), ["red"]);
  });
  test("a green run after an older red run that it does not cover says that this run passed and names the older red run", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": NEEDS_READY, "b.test.mjs": PASS });
    git(dir, "add", "-A");
    assert.notEqual(run(dir, "node --test a.test.mjs b.test.mjs").status, 0);
    const narrower = run(dir, "--setup", "touch ready", "node --test a.test.mjs");
    assert.equal(narrower.status, 0);
    assert.deepEqual(record(dir), ["red"]);
    assert.match(narrower.stdout, /the staged part is red \(red: node --test a\.test\.mjs b\.test\.mjs\)\.$/m);
    assert.match(narrower.stdout, /^verify-staged: this run passed\b.*\bolder run\b.*node --test a\.test\.mjs b\.test\.mjs/m);
  });
  test("a green run of the same command after a red run on the environment makes the part green, and a red run of its own does not say that it passed", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": NEEDS_READY });
    git(dir, "add", "-A");
    const red = run(dir, "node --test");
    assert.notEqual(red.status, 0);
    assert.doesNotMatch(red.stdout, /this run passed/);
    const green = run(dir, "--setup", "touch ready", "node --test");
    assert.equal(green.status, 0);
    assert.match(green.stdout, /^verify-staged: the staged part is green\.$/m);
    assert.deepEqual(record(dir), ["green"]);
  });
  test("a failed staged command with no test result names its dismiss command", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    const failed = run(dir, "node --test-timout=5 --test");
    assert.notEqual(failed.status, 0);
    assert.match(failed.stdout, /the staged part is red \(red: node --test-timout=5 --test\)\. It failed with no test result \(run [0-9a-f]{12}\); if it was no test failure: cd "[^"]+" && node "[^"]+" tests dismiss [0-9a-f]{12} --reason "/);
    const [line] = /cd "[^"]+" && node "[^"]+" tests dismiss \S+ --reason "[^"]*"/.exec(failed.stdout);
    execFileSync("sh", ["-c", line], { stdio: "ignore" });
    assert.deepEqual(record(dir), ["partial"]);
  });
  test("a failed staged command with a test result names no dismiss command", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": PASS.replace("{}", '{ throw new Error("x"); }') });
    git(dir, "add", "-A");
    assert.doesNotMatch(run(dir, "node --test").stdout, /dismiss/);
  });
  test("a red summary with exit 0 (a pipe) is red", () => {
    const dir = repo();
    write(dir, { "a.test.mjs": PASS.replace("{}", '{ throw new Error("x"); }') });
    git(dir, "add", "-A");
    run(dir, "node --test | cat");
    assert.deepEqual(record(dir), ["red"]);
  });
  test("a run that was not counted is partial, and the text does not say that the gate row did not run", () => {
    const dir = repo();
    write(dir, { "AGENTS.md": "## Commands\n\n| Key | Command |\n| --- | --- |\n| `gate:fast` | `node --test` |\n" });
    git(dir, "add", "-A");
    const r = run(dir, "node --test | tail -1");
    assert.deepEqual(record(dir), ["partial"]);
    assert.match(r.stdout, /the staged part is partial \(no run that counts for the gate\)\.$/m);
  });
  test("a command that runs no tests records nothing and says so", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    const r = run(dir, "echo ok");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /no test run/);
    assert.deepEqual(record(dir), []);
  });
  test("a command that failed is red, also when a later green run covers its red one", () => {
    const dir = repo();
    // A test that needs a file that a later step of the same command makes (a service that is not up yet).
    write(dir, { "a.test.mjs": 'import { test } from "node:test";\nimport { existsSync } from "node:fs";\ntest("a", () => { if (!existsSync("ready")) throw new Error("not up"); });\n' });
    git(dir, "add", "-A");
    const r = run(dir, "node --test a.test.mjs; touch ready; node --test && exit 3");
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /the staged part is red/);
    assert.deepEqual(record(dir), ["red"]);
  });
  test("a setup that fails stops before the tests", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    const r = run(dir, "--setup", "exit 7", "node --test");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /setup failed/);
    assert.deepEqual(record(dir), []);
  });
  test("an index that changes during the run records nothing", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    write(dir, { "a.mjs": "export const a = 9;\n" });
    const r = run(dir, `node --test && git -C ${dir} add a.mjs`);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /staged part changed/);
    assert.deepEqual(record(dir), []);
  });
  test("usage: no command, and outside a repository", () => {
    assert.equal(run(repo()).status, 2);
    const plain = mkdtempSync(join(tmpdir(), "verify-staged-"));
    dirs.push(plain);
    assert.equal(run(plain, "node --test").status, 2);
  });
  test("verify-staged: refuses the gate runner", () => {
    const dir = repo();
    write(dir, { "a.mjs": "export const a = 2;\n" });
    git(dir, "add", "-A");
    const r = run(dir, 'node "/kit/skills/code-health/scripts/health.mjs" gate fast');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /give the row text, not the gate runner: verify-staged runs the command in a temporary worktree/);
    assert.equal(git(dir, "worktree", "list").split("\n").length, 1);
    assert.deepEqual(record(dir), []);
  });
  test("the call itself is no test run of the working folder", () => {
    const dir = repo();
    assert.equal(recordTestRun(dir, `node ${SCRIPT} "node --test"`, "ℹ pass 1\nℹ fail 0\n", { exit: "ok" }), null);
  });
});
