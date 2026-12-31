import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BENCH_RESULT, cmdHandoff, codeFingerprint, loadProject, shipAnswer } from "./health.mjs";

const TASKS = fileURLToPath(new URL("../../handoff/scripts/tasks.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const tasks = (cwd, ...args) => spawnSync("node", [TASKS, ...args], { cwd, encoding: "utf8" }).stdout.trim();

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** A repository whose main holds the tag v0.3.3, and a branch `next` with one commit of each message. */
function repo(messages, agents = "# p\n") {
  const dir = mkdtempSync(join(tmpdir(), "ship-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"], ["tag.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": agents, "a.txt": "0\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: start");
  git(dir, "tag", "v0.3.3");
  git(dir, "checkout", "-q", "-b", "next");
  messages.forEach((m, i) => {
    write(dir, { "a.txt": `${i + 1}\n` });
    git(dir, "commit", "-qam", m);
  });
  return dir;
}

const benched = (dir, passed = true, cases = []) =>
  write(dir, { [BENCH_RESULT]: `${JSON.stringify({ code: codeFingerprint(loadProject(dir)), passed, cases, missing: [] })}\n` });
const ship = (dir) => shipAnswer(loadProject(dir));

// T-20261202-5970, D-20261203-8d93, D-20261217-5d38: one reason (not ready) and its factors, from the other owners and git.
describe("shipAnswer", () => {
  test("the main tag with no commit after it is shipped", () => {
    const dir = repo([]);
    assert.deepEqual([ship(dir).state, ship(dir).shipped], ["shipped", "0.3.3"]);
  });

  test("before the bench, a feat commit is not ready: not bench tested; after a passing bench run of HEAD it is shippable", () => {
    const dir = repo(["feat: the ship row"]);
    assert.deepEqual([ship(dir).state, ship(dir).next, ship(dir).firstFactor?.text], ["not-ready", "0.4.0", "not bench tested"]);
    benched(dir);
    assert.equal(ship(dir).state, "shippable");
  });

  test("Queue items are known defects; Todo items count as the model or the owner judged them; Backlog items never block", () => {
    const dir = repo(["fix: a"]);
    const q = tasks(dir, "add", "--list", "queue", "--title", "Bug", "--detail", "fails");
    const b = tasks(dir, "add", "--list", "backlog", "--title", "Wish");
    tasks(dir, "judge", b, "--release", "blocks", "--reason", "promised", "--by", "owner");
    const t = tasks(dir, "add", "--list", "next", "--title", "Player");
    benched(dir);
    assert.deepEqual(ship(dir).factors.map((f) => [f.text, f.count, f.unjudged]), [["known defects", 1, undefined], ["missing features", 1, 1]]);
    assert.deepEqual(ship(dir).missingItems, [{ id: t, title: "Player", release: null }]);
    tasks(dir, "close", q, "--reason", "fixed");
    tasks(dir, "judge", t, "--release", "blocks", "--reason", "promised");
    assert.deepEqual([ship(dir).firstFactor.text, ship(dir).firstFactor.unjudged], ["missing features", 0]);
    assert.deepEqual(ship(dir).missingItems, [{ id: t, title: "Player", release: "blocks", by: "model", reason: "promised" }]);
    tasks(dir, "judge", t, "--release", "later", "--reason", "next release", "--by", "owner");
    assert.equal(ship(dir).state, "shippable");
  });

  test("a main commit after the tag with no tag of its own: main not tagged", () => {
    const dir = repo(["fix: a"]);
    git(dir, "checkout", "-q", "main");
    git(dir, "merge", "-q", "--ff-only", "next");
    benched(dir);
    assert.equal(ship(dir).firstFactor.text, "main not tagged");
  });

  test("ship:check replaces the table; none turns the ship status off", () => {
    const row = (cmd) => `# p\n\n## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`ship:check\` | ${cmd} | |\n`;
    assert.equal(ship(repo(["feat: a"], row("`true`"))).state, "shippable");
    assert.equal(ship(repo(["feat: a"], row("`false`"))).firstFactor.text, "ship:check fails");
    assert.equal(ship(repo(["feat: a"], row("none"))), null);
  });

  // Owner, 2026-12-04: a multi-repo workspace shows multi-repo; a click asks for the status of each repository.
  test("a workspace with ## Repositories answers multi-repo with the names, also when it is no git repository", () => {
    const ws = mkdtempSync(join(tmpdir(), "ship-ws-"));
    dirs.push(ws);
    write(ws, { "AGENTS.md": "# ws\n\n## Repositories\n\n| Name | Path |\n| --- | --- |\n| api | ./api |\n| web | ../web |\n" });
    assert.deepEqual(ship(ws), { state: "multi-repo", repositories: ["api", "web"] });
  });

  // D-20261203-ff0b: the judgement is of what the remote branch holds, so sync comes first.
  test("commits that the remote branch lacks: not pushed (n); commits that the branch lacks: not pulled (n)", () => {
    const dir = repo(["feat: a"]);
    benched(dir);
    const remote = mkdtempSync(join(tmpdir(), "ship-remote-"));
    dirs.push(remote);
    git(remote, "init", "-q", "--bare");
    git(dir, "remote", "add", "origin", remote);
    assert.deepEqual([ship(dir).state, ship(dir).sync], ["not-pushed", { ahead: 1, behind: 0 }], "a remote that does not have the branch");
    git(dir, "push", "-q", "origin", "main", "next", "--tags");
    assert.equal(ship(dir).state, "shippable", "no upstream set: the branch of the same name on the remote");
    write(dir, { "b.txt": "1\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "fix: b");
    assert.deepEqual([ship(dir).state, ship(dir).sync], ["not-pushed", { ahead: 1, behind: 0 }]);
    git(dir, "push", "-q", "-u", "origin", "next");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    assert.deepEqual([ship(dir).state, ship(dir).sync], ["not-pulled", { ahead: 0, behind: 1 }]);
  });

  // T-20261203-7f07: a result that names HEAD can never match once it is committed; it names the source code instead.
  test("a committed bench result still counts; a source edit after it, or a failed bench, does not", () => {
    const dir = repo(["feat: a"]);
    benched(dir);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "test(bench): the result");
    assert.equal(ship(dir).state, "shippable", "committed with the code that it tested");
    write(dir, { "src.mjs": "export const x = 1;\n" });
    assert.equal(ship(dir).firstFactor?.text, "not bench tested", "the source changed after the bench");
  });

  // Owner, 2026-12-05: a test-only change made the green record of the kit stale. A record can name the test files
  // that its fingerprint leaves out (`skip`); a record without `skip` keeps the full fingerprint.
  test("a record with skip ignores a change to a skipped file, and not to another source file", () => {
    const dir = repo(["feat: a"]);
    const skip = "\\.test\\.mjs$";
    write(dir, { [BENCH_RESULT]: `${JSON.stringify({ code: codeFingerprint(loadProject(dir), new RegExp(skip)), skip, passed: true, cases: [], missing: [] })}\n` });
    write(dir, { "a.test.mjs": "export const t = 1;\n" });
    assert.equal(ship(dir).state, "shippable", "a test file changed");
    write(dir, { "src.mjs": "export const x = 2;\n" });
    assert.equal(ship(dir).firstFactor?.text, "not bench tested", "a source file changed");
  });
  test("a record without skip counts a test file too", () => {
    const dir = repo(["feat: a"]);
    benched(dir);
    write(dir, { "a.test.mjs": "export const t = 1;\n" });
    assert.equal(ship(dir).firstFactor?.text, "not bench tested");
  });

  // Owner, 2026-12-05: "not bench tested" hid a red run of the current code.
  test("a failed bench run of the current code is bench failed, with the count of the cases that did not pass", () => {
    const dir = repo(["feat: a"]);
    benched(dir, false, [{ case: "a", passed: true }, { case: "b", passed: false }, { case: "c", passed: false }]);
    assert.deepEqual(ship(dir).firstFactor, { id: "bench", text: "bench failed", count: 2 });
    write(dir, { "src.mjs": "export const x = 1;\n" });
    assert.deepEqual(ship(dir).firstFactor, { id: "bench", text: "not bench tested" }, "a failed run of older code");
  });

  test("handoff --json carries the ship answer for the pane", () => {
    const dir = repo(["feat: a"]);
    assert.equal(cmdHandoff(loadProject(dir)).ship.state, "not-ready");
  });
});
