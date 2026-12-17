import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadProject, main as health, recordStagedRun, recordTestRun, stagedFingerprint } from "../skills/code-health/scripts/health.mjs";
import { AGENTS, SAFE, UNSAFE, branch, call, commit, dirs, git, reviewed, tested, work, write } from "./stale-checks.fixture.mjs";
import { decide } from "./stale-checks.mjs";

describe("the commit gate", () => {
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

  test("T-20261211-a625: the second try asks, also in another form and with a file that is not staged", async () => {
    const dir = work();
    write(dir, { "notes.txt": "not in this commit\n" });
    assert.equal((await commit(dir, "git add src && git commit -m x")).decision, "deny");
    assert.equal((await commit(dir)).decision, "ask");
  });

  test("a refusal that also named the tasks: after the review and the tests, the commit passes", async () => {
    const dir = work();
    write(dir, { ".shark/tasks.jsonl": `${JSON.stringify({ v: 1, at: "2026-12-01T00:00:00.000Z", id: "T-20261201-aaaa", op: "add", list: "next", title: "Fix q", paths: ["src/q.py"] })}\n` });
    const first = await commit(dir);
    assert.deepEqual([first.decision, /not reviewed/.test(first.reason), /T-20261201-aaaa/.test(first.reason)], ["deny", true, true]);
    assert.equal(await commit(tested(reviewed(dir))), null);
  });

  test("T-20261210-d0ae: in a linked worktree the rows of the local file of the main working tree count", async () => {
    const main = branch(SAFE + "# x\n", "## Commands\n");
    write(main, { ".shark/local/AGENTS.md": AGENTS });
    const tree = `${main}-tree`;
    dirs.push(tree);
    git(main, "worktree", "add", "-q", "-b", "lane", tree);
    write(tree, { "src/q.py": SAFE + "# lane\n" });
    git(tree, "add", "-A");
    const r = await commit(tree);
    assert.deepEqual([r?.decision, /not reviewed[^;]*src\/q\.py/.test(r?.reason ?? "")], ["deny", true], r?.reason);
  });

  test("D-20261216-1bbc: a commit of only a .yaml file after a green run is refused until the tests run again, with no review", async () => {
    const dir = tested(reviewed(work()));
    git(dir, "commit", "-qm", "q");
    write(dir, { "deploy/netpol.yaml": "egress: []\n" });
    git(dir, "add", "-A");
    const r = await commit(dir);
    assert.equal(r?.decision, "deny", r?.reason);
    assert.match(r.reason, /no test run since the last edit/);
    assert.doesNotMatch(r.reason, /not reviewed/);
  });

  test("D-20261216-1bbc: a red run, then a .yaml fix: the commit is told to run the tests, not that they fail", async () => {
    const dir = tested(reviewed(work()), "==== 1 failed, 2 passed in 0.1s ====");
    git(dir, "commit", "-qm", "q");
    write(dir, { "deploy/netpol.yaml": "egress: [a]\n" });
    git(dir, "add", "-A");
    const r = await commit(dir);
    assert.match(r?.reason ?? "", /no test run since the last edit/);
    assert.doesNotMatch(r.reason, /tests fail/);
  });

  test("D-20261216-1bbc: a commit of only a .md file keeps a green run: silent", async () => {
    const dir = tested(reviewed(work()));
    git(dir, "commit", "-qm", "q");
    write(dir, { "docs/notes.md": "x\n" });
    git(dir, "add", "-A");
    assert.equal(await commit(dir), null);
  });

  // D-20261216-8f21: a red result on the code of the commit refuses it, also when no committed file is a test input.
  test("a commit of only a .md file after a red run on the same code: the user is asked", async () => {
    const dir = tested(reviewed(work()));
    git(dir, "commit", "-qm", "q");
    tested(dir, "==== 1 failed, 2 passed in 0.1s ====");
    write(dir, { "docs/notes.md": "x\n" });
    git(dir, "add", "-A");
    const r = await commit(dir);
    assert.equal(r?.decision, "ask");
    assert.match(r.reason, /tests fail/);
  });

  test("a staged part of only a .md file with a red verify-staged record: the user is asked", async () => {
    const dir = tested(reviewed(work()));
    git(dir, "commit", "-qm", "q");
    write(dir, { "docs/notes.md": "x\n", "src/later.py": SAFE });
    git(dir, "add", "docs/notes.md");
    const here = loadProject(dir);
    recordStagedRun(here, { code: stagedFingerprint(here), command: "pytest", output: "==== 1 failed, 2 passed in 0.1s ====\n", exit: 1, dir });
    const r = await commit(dir);
    assert.equal(r?.decision, "ask");
    assert.match(r.reason, /tests fail on the staged part/);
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

  test("a review that cannot run does not lock the commit: the second try asks", async () => {
    const dir = work(SAFE + "# z\n", AGENTS.replace(/`node [^`]*fake-sast[^`]*`/, "`no-such-tool {file}`"));
    health(["review"], dir);
    assert.deepEqual([(await commit(dir)).decision, (await commit(dir)).decision], ["deny", "ask"]);
  });
});
