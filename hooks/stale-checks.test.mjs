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
const VERIFY = fileURLToPath(new URL("../skills/commit-blocks/scripts/verify-staged.mjs", import.meta.url));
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
  write(dir, { "AGENTS.md": agents, "src/q.py": SAFE, "src/q.test.mjs": 'import { test } from "node:test";\ntest("q", () => {});\n' }); // a run of 0 tests is not green (D-20261201-7580)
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

  test("a quoted path of git -C and cd is read as a path", async () => {
    const dir = branch(UNSAFE);
    const spaced = join(dirname(dir), "a b");
    execFileSync("mv", [dir, spaced]);
    const session = branch(UNSAFE);
    git(session, "push", "-q");
    assert.equal(await decide(call(session, "git push")), null, "the session repository has nothing to say");
    assert.ok(await decide(call(session, `git -C "${spaced}" push`)), "the quoted folder is the one that is checked");
    assert.ok(await decide(call(session, `cd "${spaced}" && git push`)));
  });

  test("a folder from a variable, ~ or a substitution is not the session repository: the user is asked", async () => {
    const session = branch(UNSAFE);
    const other = branch(UNSAFE);
    for (const command of [`WT=${other}; cd "$WT" && git push`, `git -C "$WT" push`, `git -C ~/x push`, "cd $(pwd) && git push", "git -C `pwd` push"]) {
      const answer = await decide(call(session, command));
      assert.equal(answer?.decision, "ask", command);
      assert.match(answer.reason, /variable, `~` or a substitution/, command);
      assert.doesNotMatch(answer.reason, /q\.py/, `${command}: it names no file of the session repository`);
    }
  });

  test("an unknown folder is silent where shark checks nothing: not opted in, hook.review off, no git", async () => {
    const off = `${AGENTS}\n## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| \`hook.review\` | \`off\` |\n`;
    const plain = mkdtempSync(join(tmpdir(), "stale-checks-plain-"));
    dirs.push(plain);
    for (const session of [branch(UNSAFE, "# no rows\n"), branch(UNSAFE, off), plain]) {
      for (const command of ['cd "$WT" && git push', 'git -C "$WT" push']) assert.equal(await decide(call(session, command)), null, command);
    }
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

  // D-20261130-5819: the gate checked the working folder, so a part of a split could fail alone and land all the same.
  describe("a commit of a part", () => {
    const split = () => {
      const dir = work();
      write(dir, { "src/r.py": SAFE });
      return tested(reviewed(dir));
    };
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined }; // else the inner `node --test` reports to this run
    const verify = (dir, command) => spawnSync("node", [VERIFY, command], { cwd: dir, encoding: "utf8", env });

    test("the working folder is tested, the staged part is not: refused with the command, then the user is asked", async () => {
      const dir = split();
      const first = await commit(dir);
      assert.equal(first.decision, "deny");
      assert.match(first.reason, /staged part is not the code that was tested[^;]*verify-staged\.mjs/);
      assert.equal((await commit(dir)).decision, "ask");
    });
    test("the staged part passed alone: silent; the rest is the tested folder: silent", async () => {
      const dir = split();
      const r = verify(dir, "node --test");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(await commit(dir), null);
      git(dir, "commit", "-qm", "part one");
      git(dir, "add", "-A");
      assert.equal(await commit(dir), null);
    });
    test("the staged part failed alone: the user is asked at once", async () => {
      const dir = split();
      assert.notEqual(verify(dir, "node --test src/r.py && pytest-that-is-not-there").status, 0);
      const r = await commit(dir);
      assert.deepEqual([r.decision, /tests fail on the staged part/.test(r.reason)], ["ask", true]);
    });
    test("a new staged edit after the check is not covered", async () => {
      const dir = split();
      verify(dir, "node --test");
      write(dir, { "src/q.py": SAFE + "# later\n" });
      git(dir, "add", "src/q.py");
      reviewed(dir);
      assert.match((await commit(dir)).reason, /staged part/);
    });
    test("red tests of the rest of the work do not stop a part that passed alone", async () => {
      const dir = split();
      verify(dir, "node --test");
      recordTestRun(dir, "pytest", "==== 1 failed, 2 passed in 0.1s ====");
      assert.equal(await commit(dir), null);
    });
    test("git add of some paths in the same command: what it stages is not known, so it goes in its own command", async () => {
      const dir = split();
      git(dir, "reset", "-q");
      assert.match((await commit(dir, "git add src/q.py && git commit -m x")).reason, /git add in its own command/);
      assert.match((await commit(dir, "git commit -am x")).reason, /git add in its own command/, "src/r.py is untracked");
      assert.equal(await commit(dir, "git add -A && git commit -m x"), null);
      assert.equal(await commit(dir, "git add src/q.py src/r.py && git commit -m x"), null);
      assert.equal(await commit(dir, "git add src && git commit -m x"), null);
      assert.match((await commit(dir, "git add -p src && git commit -m x")).reason, /git add in its own command/);
    });
    test("a text file that is not staged is no part: silent", async () => {
      const dir = tested(reviewed(work()));
      write(dir, { "NOTES.md": "x\n" });
      assert.equal(await commit(dir), null);
    });
    test("a project with a gate row: the gate must run on the staged part", async () => {
      const dir = work(SAFE + "# new\n", `${AGENTS}| \`gate:fast\` | \`node --test --test-reporter=tap\` | |\n`);
      write(dir, { "src/r.py": SAFE });
      recordTestRun(dir, "node --test --test-reporter=tap", "# pass 3\n# fail 0\n");
      reviewed(dir);
      verify(dir, "node --test");
      assert.match((await commit(dir)).reason, /staged part/);
      assert.equal(verify(dir, "node --test --test-reporter=tap").status, 0);
      assert.equal(await commit(dir), null);
    });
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

  test("a commit in another repository is decided on that repository, also with a quoted path", async () => {
    const session = work();
    const own = reviewed(session);
    const other = work(SAFE + "# o\n");
    const clean = work(SAFE + "# c\n", "# no rows\n");
    for (const make of [(o) => `git -C "${o}" commit -m x`, (o) => `cd "${o}" && git commit -m x`]) {
      assert.equal(await commit(own, make(clean)), null, "no shark rows there: nothing to check");
      assert.ok(await commit(clean, make(other)), "the other repository is not reviewed");
    }
    assert.equal((await commit(session, 'WT=/x; cd "$WT" && git commit -m x')).decision, "ask");
  });

  test("a review that cannot run does not lock the commit: the second try asks", async () => {
    const dir = work(SAFE + "# z\n", AGENTS.replace(/`node [^`]*fake-sast[^`]*`/, "`no-such-tool {file}`"));
    health(["review"], dir);
    assert.deepEqual([(await commit(dir)).decision, (await commit(dir)).decision], ["deny", "ask"]);
  });
});
