import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProject, main as health, recordStagedRun, recordTestRun, stagedFingerprint } from "../skills/code-health/scripts/health.mjs";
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

  // Changed expectation (D-20261201-beb8): an unknown folder is checked in each candidate repository. `~/x` is known (R6).
  test("C9: a push with an unknown folder asks only with a reason", async () => {
    const session = branch(UNSAFE);
    git(session, "push", "-q");
    const other = branch(UNSAFE);
    health(["review", "--base", git(other, "rev-parse", "@{u}")], other);
    for (const command of [`WT=${other}; cd "\${WT%/}" && git push`, `WT=${other}\ncd "\${WT%/}"\ngit push`, `ls ${other}; cd "$WT" && gh pr create --fill`]) {
      for (const time of ["first", "second"]) {
        const answer = await decide(call(session, command));
        assert.equal(answer?.decision, "ask", `${command}, ${time}`);
        assert.match(answer.reason, /1 open finding/, command);
        assert.ok(answer.reason.includes(`${realpathSync(other)}: `), answer.reason);
      }
    }
    for (const command of ['git -C "$WT" push', "git -C ~/x push", "cd $(pwd) && git push", "git -C `pwd` push"]) assert.equal(await decide(call(session, command)), null, command);
    const known = await decide(call(session, `WT=${other}; cd "$WT" && git push`));
    assert.deepEqual([known?.decision, /1 open finding/.test(known.reason), known.reason.includes(`${realpathSync(other)}: `)], ["ask", true, false], known.reason);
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

  describe("a red run with no test result (D-20261201-5f8a)", () => {
    const TYPO = "go test -timout 5m ./...";
    const failed = (dir) => (recordTestRun(dir, TYPO, "flag provided but not defined\n", { exit: "failed" }), dir);
    const dismiss = (dir, reason) => {
      const [, id] = /tests dismiss ([0-9a-f]{12}) /.exec(reason);
      return health(["tests", "dismiss", id, "--reason", "typing error"], dir).code;
    };

    test("a red run with no test result is refused with its dismiss command", async () => {
      const dir = failed(tested(reviewed(work())));
      const first = await commit(dir);
      assert.equal(first.decision, "deny");
      assert.match(first.reason, /`go test -timout 5m \.\/\.\.\.` failed with no test result \(run [0-9a-f]{12}\)/);
      assert.match(first.reason, /cd "[^"]+" && node "[^"]+health\.mjs" tests dismiss [0-9a-f]{12} --reason "/);
      assert.equal((await commit(dir)).decision, "ask", "the same state again: the user decides");
      assert.equal(dismiss(dir, first.reason), 0);
      assert.equal(await commit(dir), null, "the gate is silent when the only fact is a dismissed run");
    });

    test("the dismiss command of the text runs as it is", async () => {
      const dir = failed(tested(reviewed(work())));
      const [line] = /cd "[^"]+" && node "[^"]+" tests dismiss \S+ --reason "[^"]*"/.exec((await commit(dir)).reason);
      execFileSync("sh", ["-c", line], { stdio: "ignore" });
      assert.equal(await commit(dir), null);
    });

    test("a counted failure asks and names its command; a dismissed run is named", async () => {
      const dir = failed(tested(reviewed(work())));
      assert.equal(dismiss(dir, (await commit(dir)).reason), 0);
      recordTestRun(dir, "pytest", "==== 1 failed, 2 passed in 0.1s ====");
      const r = await commit(dir);
      assert.equal(r.decision, "ask");
      assert.match(r.reason, /tests fail on this code: `pytest`; dismissed: `go test -timout 5m \.\/\.\.\.` \(typing error\)\.$/);
      assert.doesNotMatch(r.reason, /tests dismiss/);
    });

    test("a counted failure next to a run with no test result asks at once", async () => {
      const dir = failed(tested(reviewed(work()), "==== 1 failed, 2 passed in 0.1s ===="));
      const r = await commit(dir);
      assert.deepEqual([r.decision, /tests fail on this code: `pytest`; .*tests dismiss/.test(r.reason)], ["ask", true]);
    });

    test("a staged part: the same, and a record of an older kit without its runs asks as before", async () => {
      const dir = work();
      write(dir, { "src/r.py": SAFE });
      reviewed(dir);
      const here = loadProject(dir);
      const code = stagedFingerprint(here);
      tested(dir);
      recordStagedRun(here, { code, command: TYPO, output: "x\n", exit: 2, dir });
      const first = await commit(dir);
      assert.deepEqual([first.decision, /failed with no test result/.test(first.reason)], ["deny", true]);
      writeFileSync(join(dir, ".git/shark-health/staged-tests.json"), JSON.stringify({ [code]: { state: "red", command: "pytest", at: 1 } }));
      const old = await commit(dir);
      assert.deepEqual([old.decision, /tests fail on the staged part\.$/.test(old.reason)], ["ask", true]);
    });
  });

  describe("a doubt: a red run in a folder that shark does not know", () => {
    const UNKNOWN = 'cd "$W" && pytest';
    const doubtful = (dir) => (recordTestRun(dir, UNKNOWN, "==== 1 failed, 2 passed in 0.1s ====", { exit: "failed" }), dir);
    const dismissDoubt = (dir, reason) => health(["tests", "dismiss", /tests dismiss ([0-9a-f]{12}) /.exec(reason)[1], "--reason", "ran in another repository"], dir).code;

    test("the gate refuses with the fact and the doubt, then asks, and a dismissal ends it", async () => {
      const dir = doubtful(tested(reviewed(work())));
      const first = await commit(dir);
      assert.equal(first.decision, "deny");
      assert.match(first.reason, /`pytest` failed in a folder that shark does not know, after the last green run here\. Run the tests here again, or, if that run was not in this repository: cd "[^"]+" && node "[^"]+health\.mjs" tests dismiss [0-9a-f]{12} --reason "/);
      assert.equal((await commit(dir)).decision, "ask", "the same state again: the user decides");
      assert.equal(dismissDoubt(dir, first.reason), 0);
      assert.equal(await commit(dir), null);
    });

    test("a whole-suite run in this repository ends it, green or red", async () => {
      const dir = doubtful(tested(reviewed(work())));
      assert.equal((await commit(dir)).decision, "deny");
      tested(dir);
      assert.equal(await commit(dir), null);
      doubtful(dir);
      assert.equal((await commit(dir)).decision, "ask");
      recordTestRun(dir, "pytest", "==== 1 failed, 2 passed in 0.1s ====");
      const r = await commit(dir);
      assert.match(r.reason, /tests fail on this code: `pytest`/);
      assert.doesNotMatch(r.reason, /does not know/);
    });

    test("a run of a part of the suite leaves it", async () => {
      const dir = doubtful(tested(reviewed(work())));
      recordTestRun(dir, "pytest tests/one.py", "==== 1 passed in 0.1s ====");
      assert.match((await commit(dir)).reason, /failed in a folder that shark does not know/);
    });

    test("a repository with no record gets a doubt too, and an edit ends it", async () => {
      const dir = doubtful(reviewed(work()));
      assert.match((await commit(dir)).reason, /failed in a folder that shark does not know/);
      write(dir, { "src/q.py": SAFE + "# newer\n" });
      git(dir, "add", "-A");
      assert.doesNotMatch((await commit(dir)).reason, /does not know/);
    });

    test("a red run in a known folder is unchanged: no doubt text", async () => {
      const dir = tested(reviewed(work()), "==== 1 failed, 2 passed in 0.1s ====");
      assert.doesNotMatch((await commit(dir)).reason, /does not know/);
    });

    test("a push is not refused for a doubt", async () => {
      const dir = doubtful(tested(reviewed(work())));
      const r = await decide(call(dir, "git push"));
      assert.doesNotMatch(r?.reason ?? "", /does not know/);
    });
  });

  test("stale-checks: the stale text names the gate runner", async () => {
    const row = (key) => `${AGENTS}| \`${key}\` | \`pytest\` | |\n`;
    const gate = await commit(reviewed(work(SAFE + "# new\n", row("gate:fast"))));
    assert.match(gate.reason, /Run the gate: node "[^"]+health\.mjs" gate fast/);
    const unit = await commit(reviewed(work(SAFE + "# new\n", row("gate:unit"))));
    assert.match(unit.reason, /Run the gate: node "[^"]+health\.mjs" gate unit\b/);
    const scoped = await commit(reviewed(work(SAFE + "# new\n", `${AGENTS}| \`gate:scoped\` | \`pytest <paths>\` | |\n| \`gate:fast\` | \`pytest\` | |\n`)));
    assert.match(scoped.reason, /health\.mjs" gate fast\b/);
    const test = await commit(reviewed(work(SAFE + "# new\n", row("test"))));
    assert.match(test.reason, /Run the gate: node "[^"]+health\.mjs" gate test/);
  });

  describe("T15: the reason of a run of 0 tests (D-20261201-7580)", () => {
    const row = (command) => `${AGENTS}| \`gate:fast\` | \`${command}\` | |\n`;
    const zero = (dir, command = "node --test") => (recordTestRun(dir, command, "ℹ pass 0\nℹ fail 0\n", { exit: "ok" }), dir);
    const NO_TEST = /the last test run on this code ran no test/;

    test("a whole change: the gate says that no test ran, for a staged and for an added change", async () => {
      const dir = zero(reviewed(work(SAFE + "# new\n", row("node --test"))));
      const staged = await commit(dir);
      assert.deepEqual([staged?.decision, NO_TEST.test(staged?.reason)], ["deny", true]);
      git(dir, "reset", "-q");
      assert.match((await commit(dir, "git add -A && git commit -m x")).reason, NO_TEST);
    });
    test("an edit after it, a run that is no gate, and a green run: not the reason", async () => {
      const dir = zero(reviewed(work(SAFE + "# new\n", row("node --test"))));
      write(dir, { "src/q.py": SAFE + "# newer\n" });
      git(dir, "add", "-A");
      assert.match((await commit(dir)).reason, /no test run since the last edit/);
      assert.match((await commit(zero(reviewed(work(SAFE + "# new\n", row("pytest")))))).reason, /no test run since the last edit/);
      assert.equal(await commit(tested(zero(reviewed(work(SAFE + "# new\n", row("pytest")))))), null);
    });
    test("a staged part: the gate says that no test ran on it", async () => {
      const dir = work(SAFE + "# new\n", row("node --test"));
      write(dir, { "src/r.py": SAFE });
      reviewed(dir);
      const here = loadProject(dir);
      recordStagedRun(here, { code: stagedFingerprint(here), command: "node --test", output: "ℹ pass 0\nℹ fail 0\n", exit: 0, dir });
      assert.match((await commit(dir)).reason, /the last test run on the staged part ran no test[^;]*verify-staged\.mjs/);
    });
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
      write(dir, { "src/q.test.mjs": 'import { test } from "node:test";\ntest("q", () => { throw new Error("x"); });\n' });
      git(dir, "add", "src/q.test.mjs");
      reviewed(dir);
      assert.notEqual(verify(dir, "node --test src/q.test.mjs && pytest-that-is-not-there").status, 0);
      const r = await commit(dir);
      assert.deepEqual([r.decision, /tests fail on the staged part/.test(r.reason)], ["ask", true]);
    });
    test("a green run that does not cover an older red run of the staged part: the user is asked, and told that the last run passed", async () => {
      const dir = split();
      write(dir, {
        "src/q.test.mjs": 'import { test } from "node:test";\ntest("q", () => { throw new Error("x"); });\n',
        "src/p.test.mjs": 'import { test } from "node:test";\ntest("p", () => {});\n',
      });
      git(dir, "add", "src/q.test.mjs", "src/p.test.mjs");
      reviewed(dir);
      assert.notEqual(verify(dir, "node --test src/q.test.mjs src/p.test.mjs").status, 0);
      assert.equal(verify(dir, "node --test src/p.test.mjs").status, 0);
      const r = await commit(dir);
      assert.equal(r.decision, "ask");
      assert.match(r.reason, /tests fail on the staged part: `node --test src\/q\.test\.mjs src\/p\.test\.mjs`/);
      assert.match(r.reason, /the last run passed but does not cover it: `node --test src\/p\.test\.mjs`/);
    });
    // Changed expectation (D-20261201-5f8a): the file is not staged, so node runs no test; the owner was asked at once.
    test("a staged command that failed with no test result: refused, then the user is asked", async () => {
      const dir = split();
      assert.notEqual(verify(dir, "node --test src/r.py && pytest-that-is-not-there").status, 0);
      assert.deepEqual([(await commit(dir)).decision, (await commit(dir)).decision], ["deny", "ask"]);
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
  });

  describe("the folder of the commit", () => {
    const idle = (agents) => branch(SAFE + "# x\n", agents);
    const QUOTED = ['git -c user.name="A B" -c user.email=a@b commit -m x', 'GIT_AUTHOR_DATE="2026-01-01 10:00" git commit -m x', "git -c user.name='A B' commit -m x", "echo $((1<<k))\ngit commit -m x"];
    const UNKNOWN = 'cd "$WT" && git commit -m x';
    const UNSURE = 'cd "${WT%/}" && git commit -m x';
    const workspace = (...repos) => {
      const dir = mkdtempSync(join(tmpdir(), "stale-checks-ws-"));
      dirs.push(dir);
      write(dir, { "AGENTS.md": `## Repositories\n\n| Name | Path |\n| --- | --- |\n${repos.map((r, i) => `| r${i} | ${r} |\n`).join("")}` });
      return dir;
    };

    test("C1: a commit after a cd line is checked in that repository (lane 1 F2)", async () => {
      for (const make of [(o) => `cd ${o}\ngit commit -m x`, (o) => `set -e\ncd "${o}"\ngit add -A\ngit commit -m x`, (o) => `cd -- ${o} && git commit -m x`]) {
        const session = work(SAFE + "# session\n");
        const other = work();
        git(other, "mv", "src/q.py", "src/other.py");
        const { reason } = await commit(session, make(other));
        assert.match(reason, /src\/other\.py/, make("B"));
        assert.doesNotMatch(reason, /q\.py/, make("B"));
        assert.equal(await commit(session, make(idle("# no rows\n"))), null, make("B"));
      }
    });
    test("C1: a heredoc body and a message hold no commit and no folder (lane 1 O5)", async () => {
      const session = work();
      assert.equal(await commit(session, `cat > n.md <<'EOF'\ngit commit -m x\nEOF\ncd ${idle("# no rows\n")} && git commit -m x`), null);
      assert.equal(await commit(idle(), 'git commit -m "docs: run (cd ~/x && make)" && git push --dry-run'), null);
    });
    test("C2: a quoted option value asks nothing (lane 1 F3, O3)", async () => {
      for (const c of QUOTED) assert.equal(await commit(idle(), c), null, c);
    });
    test("C3: a quoted option value keeps the real reason (lane 1 F3, O3)", async () => {
      for (const c of QUOTED) {
        const { decision, reason } = await commit(work(), c);
        assert.equal(decision, "deny", c);
        assert.match(reason, /not reviewed[^;]*src\/q\.py.*review --base/, c);
        assert.doesNotMatch(reason, /folder of this command/, c);
      }
    });
    test("C4: an unknown folder asks nothing when no candidate has something to say", async () => {
      const other = idle();
      for (const c of [`WT=${other}; ${UNSURE}`, `WT=${other}\ncd "\${WT%/}"\ngit commit -m x`, `git -C "$(git rev-parse --show-toplevel)" commit -m x`, `pushd ${other} && git commit -m x`]) assert.equal(await commit(idle(), c), null, c);
      assert.equal(await commit(tested(reviewed(work())), UNKNOWN), null, "staged work that is reviewed and tested");
    });
    test("C5: an unknown folder is checked in each repository that the command names", async () => {
      for (const make of [(o) => `WT=${o}; ${UNSURE}`, (o) => `export WT=${o}\n${UNSURE}`, (o) => `pushd ${o} && git commit -m x`, (o) => `GIT_WORK_TREE=${o} git commit -m x`, (o) => `git --work-tree=${o} commit -m x`, (o) => `git --work-tree ${o} commit -m x`, (o) => `export GIT_WORK_TREE=${o}; git commit -m x`]) {
        const session = idle();
        const other = work();
        const c = make(other);
        const first = await commit(session, c);
        assert.equal(first?.decision, "deny", c);
        assert.match(first.reason, /src\/q\.py/);
        assert.ok(first.reason.startsWith(`shark code-health, before this commit: ${realpathSync(other)}: not reviewed`), first.reason);
        assert.match(first.reason, /folder of this command is not known.*run it with a literal path\.$/i);
        assert.equal((await commit(session, c)).decision, "ask", c);
      }
    });
    test("C5: git add -A in the unknown folder counts for the candidate", async () => {
      const other = work();
      git(other, "reset", "-q");
      assert.equal(await commit(idle(), `WT=${other}; ${UNSURE}`), null, "nothing is staged");
      assert.equal((await commit(idle(), `WT=${other}; cd "\${WT%/}" && git add -A && git commit -m x`)).decision, "deny");
    });
    test("a literal assignment of the same command gives the folder: the gate answers for that repository", async () => {
      for (const make of [(o) => `WT=${o}; ${UNKNOWN}`, (o) => `export WT=${o}\n${UNKNOWN}`]) {
        const c = make(work());
        const first = await commit(idle(), c);
        assert.equal(first?.decision, "deny", c);
        assert.ok(first.reason.startsWith("shark code-health, before this commit: not reviewed since the last edit: 1 file (src/q.py)."), first.reason);
        assert.doesNotMatch(first.reason, /folder of this command is not known/);
      }
    });
    test("C6: an unknown folder falls back to the session repository (changed expectation, D-20261201-beb8)", async () => {
      for (const c of [UNKNOWN, 'WT=/x; cd "${WT%/}" && git commit -m x', 'git $OPTS commit -m x', 'git -C "$WT" commit -m x']) {
        const session = work();
        const first = await commit(session, c);
        assert.equal(first?.decision, "deny", c);
        assert.match(first.reason, /src\/q\.py.*folder of this command is not known/);
        assert.equal((await commit(session, c)).decision, "ask", c);
      }
    });
    test("C7: a workspace checks its repositories for an unknown folder (f4f3)", async () => {
      const last = work();
      const ws = workspace(idle(), last);
      const first = await commit(ws, UNKNOWN);
      assert.equal(first?.decision, "deny");
      assert.ok(first.reason.includes(`${realpathSync(last)}: not reviewed`), first.reason);
      assert.equal((await commit(ws, UNKNOWN)).decision, "ask");
    });
    test("C8: a clean workspace asks nothing", async () => {
      assert.equal(await commit(workspace(idle(), idle(), "/not/there"), UNKNOWN), null);
    });
    test("C10: too many candidates give the plain question", async () => {
      const six = Array.from({ length: 6 }, () => idle());
      const { decision, reason } = await commit(idle(), `ls ${six.join(" ")}; ${UNKNOWN}`);
      assert.deepEqual([decision, /comes from a variable, `~` or a substitution/.test(reason)], ["ask", true]);
      assert.equal(await commit(idle(), `ls ${six.slice(0, 4).join(" ")}; ${UNKNOWN}`), null, "five are checked");
    });
    test("C11: no shark rows, no answer", async () => {
      const off = work(SAFE + "# n\n", "# no rows\n");
      assert.equal(await commit(off, UNKNOWN), null);
      const six = Array.from({ length: 6 }, () => idle("# no rows\n"));
      assert.equal(await commit(off, `ls ${six.join(" ")}; ${UNKNOWN}`), null, "also with too many candidates");
    });
    test("C12: dry-run is not gated; a global option does not hide commit", async () => {
      const dir = work();
      assert.equal(await commit(dir, "git commit --dry-run"), null);
      assert.equal((await commit(dir, "git --no-pager commit -m x")).decision, "deny");
      assert.deepEqual(kindsOf("if true; then git commit -m x; fi"), ["commit"]);
    });

    const clock = (...times) => () => times.length > 1 ? times.shift() : times[0];
    test("C13: the candidate check stops at its time limit and says nothing (D2.5)", async () => {
      const [second, third] = [work(), work()];
      const late = { now: clock(0, 4000) };
      const c = `A=${second}; B=${third}; ${UNKNOWN}`;
      assert.equal(await decide(call(idle(), c), late), null);
      assert.equal((await commit(idle(), c)).decision, "deny", "second was not read before the limit: this is its first try");
    });
    test("C14: a reason found before the limit is still given", async () => {
      const first = work();
      const answer = await decide(call(first, `A=${work()}; ${UNKNOWN}`), { now: clock(0, 4000) });
      assert.equal(answer?.decision, "deny");
      assert.ok(answer.reason.includes(`${realpathSync(first)}: not reviewed`), answer.reason);
    });
    test("C13b: the limit is only for the unknown folder", async () => {
      const late = () => ({ now: clock(0, 99_000) });
      assert.equal((await decide(call(work(), "git commit -m x"), late())).decision, "deny");
      assert.equal((await decide(call(idle(), `cd ${idle()} && git commit -m x; cd ${work()} && git commit -m x`), late())).decision, "deny", "each known folder is checked");
    });

    describe("a cd to a folder that is not there", () => {
      const MISSING = ["cd nope; git commit -m x", "cd nope\ngit commit -m x", "cd sub && cd nope; git commit -m x"];
      const missingFrom = (dir) => [...MISSING, `cd ${dir}\r\ngit commit -m x`];

      test("S1: the commit can run in the folder before, so the session repository is checked", async () => {
        for (const c of missingFrom(idle())) {
          const session = work();
          const first = await commit(session, c);
          assert.equal(first?.decision, "deny", JSON.stringify(c));
          assert.match(first.reason, /src\/q\.py.*folder of this command is not known/, c);
          assert.equal((await commit(session, c)).decision, "ask", c);
        }
      });
      test("S2: a commit that cannot run is silent", async () => {
        const session = work();
        for (const c of ["cd /nope && git commit -m x", "git -C nope commit -m x"]) assert.equal(await commit(session, c), null, c);
      });
      test("S3: a folder that the command makes stays known", async () => {
        const session = work();
        for (const c of ["mkdir d; cd d; git commit -m x", "git worktree add ../w\ncd ../w\ngit commit -m x", "mkdir d\ncd d\ngit commit -m x", "git clone u r; cd r; git commit -m x", "git init n && cd n && git commit -m x"]) assert.equal(await commit(session, c), null, JSON.stringify(c));
      });
      test("S4: a missing folder in a clean project is silent", async () => {
        const clean = tested(reviewed(work()));
        for (const c of missingFrom(clean)) assert.equal(await commit(clean, c), null, JSON.stringify(c));
      });
    });

    test("git add: only the steps in the repository of the commit count", async () => {
      const dir = work();
      git(dir, "reset", "-q");
      const other = idle();
      assert.equal(await commit(dir, `cd ${other} && git add -A && cd ${dir} && git commit -m x`), null);
      assert.equal((await commit(dir, `cd ${dir}/src && git add q.py && cd .. && git commit -m x`)).decision, "deny");
      assert.equal(await commit(dir, "git worktree add ../w && git commit -m x"), null, "worktree add stages nothing");
      assert.equal(await commit(dir, 'git commit -m"a"'), null, "-m with its message is no -a");
      for (const add of ["xargs git add", `xargs git -C ${dir} add`, "env git add -A"]) assert.ok(await commit(dir, `git ls-files -m | ${add} && git commit -m x`), add);
      assert.equal(await commit(dir, "git ls-files | xargs git status && git commit -m x"), null);
    });
    test("git add of a quoted path is that path", async () => {
      const dir = tested(reviewed(work()));
      git(dir, "reset", "-q");
      assert.equal(await commit(dir, 'git add "src/q.py" && git commit -m x'), null);
    });
    test("C15: a file name that git quotes is still checked", async () => {
      const dir = work();
      write(dir, { "src/café.py": SAFE });
      tested(reviewed(dir));
      git(dir, "reset", "-q");
      assert.match((await commit(dir, "git add src/q.py && git commit -m x"))?.reason ?? "silent", /git add in its own command/);
      const named = idle();
      write(named, { "src/café.py": SAFE });
      git(named, "add", "-A");
      recordTestRun(named, "pytest", "==== 1 failed in 0.1s ====");
      assert.match((await commit(named))?.reason ?? "silent", /tests fail/);
    });
  });

  test("a review that cannot run does not lock the commit: the second try asks", async () => {
    const dir = work(SAFE + "# z\n", AGENTS.replace(/`node [^`]*fake-sast[^`]*`/, "`no-such-tool {file}`"));
    health(["review"], dir);
    assert.deepEqual([(await commit(dir)).decision, (await commit(dir)).decision], ["deny", "ask"]);
  });
});

// Owner decision D-20261202-d19c: before a commit, the gate names the open tasks that the commit touches, so the task
// store changes in the same commit as the work. The first try is refused; the same state again passes.
describe("the task check", () => {
  const TASKS = fileURLToPath(new URL("../skills/handoff/scripts/tasks.mjs", import.meta.url));
  const tasks = (dir, ...args) => execFileSync("node", [TASKS, ...args], { cwd: dir, encoding: "utf8" }).trim();
  const NO_HEALTH = "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n";
  /** A repository with no code-health rows, one open task for docs/guide.md, and a staged change of that file. */
  const touched = () => {
    const dir = branch(SAFE + "# x\n", NO_HEALTH);
    const id = tasks(dir, "add", "--list", "next", "--title", "Write the guide", "--path", "docs/", "--ref", "D-20261201-aaaa");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "tasks");
    write(dir, { "docs/guide.md": "# Guide\n" });
    git(dir, "add", "-A");
    return { dir, id };
  };
  const commit = (dir) => decide(call(dir, "git commit -m x"));

  test("a commit that touches an open task: refused one time with the task, then it passes", async () => {
    const { dir, id } = touched();
    const first = await commit(dir);
    assert.equal(first?.decision, "deny");
    assert.match(first.reason, new RegExp(`${id} "Write the guide" \\(docs/guide\\.md\\)`));
    assert.match(first.reason, /tasks\.mjs" close/);
    assert.equal(await commit(dir), null, "the same state again: the commit passes");
  });

  test("the task store in the commit (the task closed with the work): silent", async () => {
    const { dir, id } = touched();
    tasks(dir, "close", id, "--reason", "written");
    git(dir, "add", "-A");
    assert.equal(await commit(dir), null);
  });

  test("a decision id of an open task in the added lines: refused one time", async () => {
    const { dir } = touched();
    git(dir, "reset", "-q");
    write(dir, { "notes.txt": "answered D-20261201-aaaa\n" });
    git(dir, "add", "notes.txt");
    assert.match((await commit(dir))?.reason ?? "", /\(D-20261201-aaaa\)/);
  });

  test("no open task touched, or no task store: silent", async () => {
    const { dir } = touched();
    git(dir, "reset", "-q");
    write(dir, { "src/other.txt": "x\n" });
    git(dir, "add", "src/other.txt");
    assert.equal(await commit(dir), null);
    const bare = branch(SAFE + "# x\n", NO_HEALTH);
    write(bare, { "docs/guide.md": "# Guide\n" });
    git(bare, "add", "-A");
    assert.equal(await commit(bare), null);
  });
});
