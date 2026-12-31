import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { recordTestRun } from "../skills/code-health/scripts/health.mjs";
import { AGENTS, SAFE, commit, git, reviewed, tested, work, write } from "./stale-checks.fixture.mjs";

const VERIFY = fileURLToPath(new URL("../skills/commit-blocks/scripts/verify-staged.mjs", import.meta.url));

describe("the commit gate", () => {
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
});
