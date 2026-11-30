import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main as health, recordTestRun } from "../skills/code-health/scripts/health.mjs";
import { decide, kindsOf } from "./stale-checks.mjs";

// D-20261130-5803: the model may say later at a stop, but not at git commit, git push or gh pr create.
const HOOK = fileURLToPath(new URL("./stale-checks.mjs", import.meta.url));
const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const SAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = ?", (x,))\n`;
const UNSAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = " + x)\n`;
const AGENTS = `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n`;

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** A clone with one commit that is not pushed. */
function branch(text, agents = AGENTS) {
  const parent = mkdtempSync(join(tmpdir(), "stale-checks-"));
  dirs.push(parent);
  const dir = join(parent, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(parent, "origin.git")]);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": agents, "src/q.py": SAFE });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "remote", "add", "origin", join(parent, "origin.git"));
  git(dir, "push", "-q", "-u", "origin", "main");
  write(dir, { "src/q.py": text });
  git(dir, "commit", "-qam", "work");
  return dir;
}
const call = (dir, command) => ({ tool_name: "Bash", tool_input: { command }, cwd: dir });

describe("which commands", () => {
  test("git commit, git push and gh pr create, also after other steps and with -C", () => {
    for (const c of ["git push", "git push origin next", "cd x && git push -u origin b", "git -C ../api push", "FOO=1 git push"]) assert.deepEqual(kindsOf(c), ["push"], c);
    for (const c of ["git commit -m x", "git add -A && git commit -qam 'then git push'", "git -c user.name=t commit", "git -C ../api commit -F m.txt", "git commit -F - <<'EOF'\ngit push later\nEOF"]) assert.deepEqual(kindsOf(c), ["commit"], c);
    assert.deepEqual(kindsOf("gh pr create --fill"), ["pr"]);
    assert.deepEqual(kindsOf("git commit -qm x && git push"), ["commit", "push"]);
  });
  test("not a dry run, another subcommand, or the words in a message, a search or a heredoc", () => {
    for (const c of ["git push --dry-run", "git commit --dry-run", "git commit-tree abc", "git log --grep commit", 'echo "gh pr create"', "grep 'git push' README.md", "git status"]) assert.deepEqual(kindsOf(c), [], c);
  });
});

describe("the push gate", () => {
  test("work that is not reviewed: asks, names the files and the command", async () => {
    const dir = branch(SAFE + "# x\n");
    const { reason, decision } = await decide(call(dir, "git push"));
    assert.equal(decision, "ask");
    assert.match(reason, /1 file \(src\/q\.py\)/);
    assert.match(reason, /review --base [0-9a-f]{7,}/);
    assert.ok(await decide(call(dir, "gh pr create --fill")));
  });

  test("after the review against the same base: silent", async () => {
    const dir = branch(SAFE + "# x\n");
    health(["review", "--base", git(dir, "rev-parse", "@{u}")], dir);
    assert.equal(await decide(call(dir, "git push")), null);
  });

  test("a finding that is not fixed or accepted: asks", async () => {
    const dir = branch(UNSAFE);
    health(["review", "--base", git(dir, "rev-parse", "@{u}")], dir);
    assert.match((await decide(call(dir, "git push"))).reason, /1 open finding/);
  });

  test("silent: not opted in, hook.review off, nothing to push, another command", async () => {
    assert.equal(await decide(call(branch(UNSAFE, "# no rows\n"), "git push")), null);
    const off = `${AGENTS}\n## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| \`hook.review\` | \`off\` |\n`;
    assert.equal(await decide(call(branch(UNSAFE, off), "git push")), null);
    const pushed = branch(UNSAFE);
    git(pushed, "push", "-q");
    assert.equal(await decide(call(pushed, "git push")), null);
    assert.equal(await decide(call(branch(UNSAFE), "git status")), null);
  });

  test("the folder of the command counts: cd and git -C", async () => {
    const dir = branch(UNSAFE);
    assert.ok(await decide(call(dirname(dir), "cd work && git push")));
    assert.ok(await decide(call(dirname(dir), "git -C work push")));
  });

  test("a new branch without an upstream is compared with the main branch", async () => {
    const dir = branch(`${SAFE}# w\n`);
    git(dir, "push", "-q");
    git(dir, "checkout", "-qb", "topic");
    write(dir, { "src/q.py": UNSAFE });
    git(dir, "commit", "-qam", "topic");
    assert.match((await decide(call(dir, "git push -u origin topic"))).reason, /src\/q\.py/);
  });

  test("the process prints an ask decision", () => {
    const dir = branch(UNSAFE);
    const r = spawnSync("node", [HOOK], { input: JSON.stringify(call(dir, "git push")), encoding: "utf8" });
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual([spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" }).status, spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" }).stdout], [0, ""]);
  });
});

describe("the commit gate", () => {
  const work = (text = SAFE + "# new\n", agents = AGENTS) => {
    const dir = branch(SAFE + "# x\n", agents);
    write(dir, { "src/q.py": text });
    git(dir, "add", "-A");
    return dir;
  };
  const reviewed = (dir) => (health(["review"], dir), dir);
  const tested = (dir, out = "==== 3 passed in 0.1s ====") => (recordTestRun(dir, "pytest", out), dir);
  const commit = (dir, command = "git commit -m x") => decide(call(dir, command));

  test("not reviewed and not tested: refused one time with what to run, then the user is asked", async () => {
    const dir = tested(work());
    write(dir, { "src/q.py": SAFE + "# newer\n" });
    git(dir, "add", "-A");
    const first = await commit(dir);
    assert.equal(first.decision, "deny");
    assert.match(first.reason, /not reviewed[^;]*src\/q\.py/);
    assert.match(first.reason, /no test run since the last edit/);
    assert.match(first.reason, /review --base/);
    assert.equal((await commit(dir)).decision, "ask", "the same state again: the user decides");
    write(dir, { "src/q.py": SAFE + "# newest\n" });
    git(dir, "add", "-A");
    assert.equal((await commit(dir)).decision, "deny", "a new state");
  });

  test("reviewed and green: silent", async () => {
    assert.equal(await commit(tested(reviewed(work()))), null);
  });

  test("failing tests: the user is asked at once", async () => {
    const r = await commit(tested(reviewed(work()), "==== 1 failed, 2 passed in 0.1s ===="));
    assert.equal(r.decision, "ask");
    assert.match(r.reason, /tests fail/);
  });

  test("an open finding: the user is asked at once", async () => {
    const r = await commit(tested(reviewed(work(UNSAFE))));
    assert.deepEqual([r.decision, /1 open finding/.test(r.reason)], ["ask", true]);
  });

  test("a project with no test row and no recorded run: only the review counts", async () => {
    assert.equal(await commit(reviewed(work())), null);
  });

  test("the rest of a split stays silent: a commit of a part changes no content", async () => {
    const dir = work();
    write(dir, { "src/r.py": SAFE });
    tested(reviewed(dir));
    assert.equal(await commit(dir), null);
    git(dir, "commit", "-qm", "part one");
    git(dir, "add", "-A");
    assert.equal(await commit(dir), null);
  });

  test("a commit of text only is silent; git add in the same command counts all changes", async () => {
    const dir = branch(SAFE + "# x\n");
    write(dir, { "README.md": "x\n" });
    git(dir, "add", "-A");
    assert.equal(await commit(dir), null);
    write(dir, { "src/q.py": SAFE + "# y\n" });
    assert.equal(await commit(dir), null, "src/q.py is not staged");
    assert.equal((await commit(dir, "git add -A && git commit -m x")).decision, "deny");
    assert.ok(await commit(dir, "git commit -qam x"));
  });

  test("a review that cannot run does not lock the commit: the second try asks", async () => {
    const dir = work(SAFE + "# z\n", AGENTS.replace(/`node [^`]*fake-sast[^`]*`/, "`no-such-tool {file}`"));
    health(["review"], dir);
    assert.deepEqual([(await commit(dir)).decision, (await commit(dir)).decision], ["deny", "ask"]);
  });
});
