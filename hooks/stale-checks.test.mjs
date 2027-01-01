import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main as health } from "../skills/code-health/scripts/health.mjs";
import { AGENTS, SAFE, UNSAFE, branch, call, commit as commitIn, dirs, git, reviewed, work, write } from "./stale-checks.fixture.mjs";
import { decide, kindsOf } from "./stale-checks.mjs";

// D-20261130-5803: the model may say later at a stop, but not at git commit, git push or gh pr create.
const HOOK = fileURLToPath(new URL("./stale-checks.mjs", import.meta.url));

// CI run 52978702243 (2026-12-31): the maintenance of a commit removed its lock file while a fixture copied the repository.
describe("the shared repository", () => {
  test("a commit and a push start no maintenance, so nothing changes the repository during a copy", () => {
    const dir = branch(SAFE + "# x\n");
    for (const args of [["commit", "-q", "--allow-empty", "-m", "x"], ["push", "-q", "origin", "main"]]) {
      const run = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_TRACE: "1" } });
      assert.equal(run.status, 0, run.stderr);
      assert.doesNotMatch(run.stderr, /maintenance run/, args[0]);
    }
  });
});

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
  const commit = (dir, command = "git commit -m x") => decide(call(dir, command));
  const ADD_AND_COMMIT = "git add docs && git commit -m x";

  test("a commit that touches an open task: refused one time with the task, then it passes", async () => {
    const { dir, id } = touched();
    const first = await commit(dir);
    assert.equal(first?.decision, "deny");
    assert.match(first.reason, new RegExp(`${id} "Write the guide" \\(docs/guide\\.md\\)`));
    assert.match(first.reason, /tasks\.mjs" close/);
    assert.equal(await commit(dir), null, "the same state again: the commit passes");
  });

  test("T-20261211-a625: the second try passes in another form, with an unrelated file that is not staged", async () => {
    for (const [first, second] of [[ADD_AND_COMMIT, undefined], [undefined, ADD_AND_COMMIT]]) {
      const { dir } = touched();
      write(dir, { "notes.txt": "not in this commit\n" });
      assert.equal((await commit(dir, first))?.decision, "deny");
      assert.equal(await commit(dir, second), null, `${first} then ${second}`);
      assert.equal(await commit(dir, first), null, "the first form again");
    }
  });

  test("an unrelated file that changes between the tries: the second try passes", async () => {
    const { dir } = touched();
    write(dir, { "notes.txt": "one\n" });
    assert.equal((await commit(dir, ADD_AND_COMMIT))?.decision, "deny");
    write(dir, { "notes.txt": "two\n" });
    assert.equal(await commit(dir, ADD_AND_COMMIT), null);
  });

  test("told again: the file of the task changes, another task is touched, or HEAD moves", async () => {
    const { dir } = touched();
    assert.equal((await commit(dir))?.decision, "deny");
    write(dir, { "docs/guide.md": "# Guide 2\n" });
    git(dir, "add", "-A");
    assert.equal((await commit(dir))?.decision, "deny", "new content");
    write(dir, { "src/q.py": SAFE + "# D-20261202-bbbb\n" });
    git(dir, "add", "-A");
    assert.equal(await commit(dir), null, "a file of no task");
    const other = tasks(dir, "add", "--list", "next", "--title", "Fix q", "--path", "src/q.py");
    git(dir, "reset", "-q", ".shark");
    assert.match((await commit(dir))?.reason ?? "", new RegExp(other));
    assert.equal(await commit(dir), null);
    git(dir, "commit", "-q", "--allow-empty", "--only", "-m", "other work");
    assert.equal((await commit(dir))?.decision, "deny", "another commit");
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

describe("the gate row that the stale text names", () => {
  const SCOPED = `${AGENTS}| \`gate:scoped\` | \`pytest <paths>\` | |\n| \`gate:fast\` | \`pytest\` | |\n`;
  const ONLY_FAST = `${AGENTS}| \`gate:fast\` | \`pytest\` | |\n`;

  test("a project with a gate:scoped row: the text also names the scoped gate", async () => {
    const { reason } = await commitIn(reviewed(work(SAFE + "# new\n", SCOPED)));
    assert.match(reason, /Run the gate: node "[^"]+health\.mjs" gate fast/);
    assert.match(reason, /or for a change in a part: node "[^"]+health\.mjs" gate scoped <the test paths of your change>/);
  });

  test("a project with no gate:scoped row: the text is as before", async () => {
    const { reason } = await commitIn(reviewed(work(SAFE + "# new\n", ONLY_FAST)));
    assert.doesNotMatch(reason, /gate scoped/);
  });
});

describe("the task check in a session", () => {
  const TASKS = fileURLToPath(new URL("../skills/handoff/scripts/tasks.mjs", import.meta.url));
  const tasks = (dir, ...args) => execFileSync("node", [TASKS, ...args], { cwd: dir, encoding: "utf8" }).trim();
  const NO_HEALTH = "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n";
  const asks = (dir, session) => decide({ ...call(dir, "git commit -m x"), session_id: session });
  const stage = (dir, files) => (write(dir, files), git(dir, "add", "-A"));
  const broad = () => {
    const dir = branch(SAFE + "# x\n", NO_HEALTH);
    const id = tasks(dir, "add", "--list", "next", "--title", "Write docs", "--path", "docs/");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "tasks");
    stage(dir, { "docs/a.md": "a\n" });
    return { dir, id };
  };

  test("a task told in this session does not refuse a later commit, also after HEAD moved", async () => {
    const { dir } = broad();
    assert.equal((await asks(dir, "s1"))?.decision, "deny");
    git(dir, "commit", "-qm", "first");
    stage(dir, { "docs/b.md": "b\n" });
    assert.equal(await asks(dir, "s1"), null);
  });

  test("a new task id or a new session refuses once", async () => {
    const { dir } = broad();
    assert.equal((await asks(dir, "s1"))?.decision, "deny");
    git(dir, "commit", "-qm", "first");
    stage(dir, { "docs/b.md": "b\n" });
    assert.equal((await asks(dir, "s2"))?.decision, "deny", "a new session");
    const other = tasks(dir, "add", "--list", "next", "--title", "Fix q", "--path", "src/q.py");
    git(dir, "reset", "-q", ".shark");
    stage(dir, { "src/q.py": SAFE + "# y\n" });
    git(dir, "reset", "-q", ".shark");
    assert.match((await asks(dir, "s2"))?.reason ?? "", new RegExp(other));
  });
});
