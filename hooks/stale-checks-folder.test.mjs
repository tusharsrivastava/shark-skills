import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { recordTestRun } from "../skills/code-health/scripts/health.mjs";
import { SAFE, branch, call, commit, dirs, git, reviewed, tested, work, write } from "./stale-checks.fixture.mjs";
import { decide, kindsOf } from "./stale-checks.mjs";

describe("the commit gate", () => {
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
});
