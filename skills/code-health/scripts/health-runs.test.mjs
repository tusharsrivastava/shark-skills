import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, agents, ARCH_OK, repo, write, SAFE } from "./health.fixture.mjs";
import { lastTestRun, loadProject, main, recordStagedRun, recordTestRun, stagedFingerprint, stagedTestState, testCoverage, testState } from "./health.mjs";

// Owner decision 2026-11-29: the kit owns the test results and the handoff facts; the side pane only draws them.
// Before, the pane parsed test output and HANDOFF.md itself, so the pane and `health.mjs grade` could disagree.
describe("the last test run", () => {
  test("a test command's counts are recorded in the git folder, not in the work tree", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(recordTestRun(dir, "cat log.txt", "==== 2 failed, 8 passed in 1.0s ===="), null);
    const run = recordTestRun(dir, "pytest -q", "==== 2 failed, 8 passed in 1.0s ====");
    assert.deepEqual([run.command, run.passed, run.failed], ["gate:fast", 8, 2]);
    assert.deepEqual(lastTestRun(loadProject(dir)), run);
    assert.equal(git(dir, "status", "--porcelain"), "");
  });

  test("failing tests cap the grade at C; the next green run lifts the cap without a new scan", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], dir);
    recordTestRun(dir, "pytest", "==== 2 failed, 8 passed in 1.0s ====");
    const red = main(["grade"], dir).grade;
    assert.equal(red.overall.grade, "C");
    assert.deepEqual(red.overall.cappedBy, ["2 failing tests"]);
    assert.deepEqual([red.tests.passed, red.tests.failed], [8, 2]);
    recordTestRun(dir, "pytest", "==== 10 passed in 1.0s ====");
    const green = main(["grade"], dir).grade;
    assert.equal(green.cached, true);
    assert.notEqual(green.overall.grade, "C");
    assert.equal(green.tests.failed, 0);
  });
});

describe("recordTestRun with the context of a gate row", () => {
  const GO_ROW = "| `gate:fast` | `go vet ./... && go test ./...` | |\n";
  const goRepo = () => repo({ "a.go": "package a\n", "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n${GO_ROW}` });

  test("a step of the row that runs alone is partial, and whole with the other steps as context", () => {
    const alone = goRepo();
    recordTestRun(alone, "go test ./...", "ok\tpkg\t0.1s\n", { exit: "ok" });
    assert.deepEqual([testState(loadProject(alone)), testCoverage(loadProject(alone))], ["green", "partial"]);
    const whole = goRepo();
    recordTestRun(whole, "go test ./...", "ok\tpkg\t0.1s\n", { exit: "ok", context: [{ command: "go vet ./...", dir: whole }] });
    assert.deepEqual([testState(loadProject(whole)), testCoverage(loadProject(whole))], ["green", "whole"]);
  });
});

describe("a cut test run (D-20261129-29e5)", () => {
  test("it replaces an older green run: never a stale A+; visible failures cap the grade", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], dir);
    recordTestRun(dir, "pytest", "==== 10 passed in 1.0s ====");
    const cut = recordTestRun(dir, "pytest | tail -5", "FAILED tests/test_a.py::test_x - AssertionError\n");
    assert.deepEqual([cut.cut, cut.failing, cut.passed], [true, true, null]);
    const g = main(["grade"], dir).grade;
    assert.equal(g.overall.grade, "C");
    assert.deepEqual(g.overall.cappedBy, ["failing tests (output cut)"]);
  });
});

// D-20261130-5803: before a commit the model must know that the tests ran on this code. Seen 2026-11-30: one record
// held the last run only, so a green run of one suite hid a red run of another, and an old run stood for new code.
describe("the test state of the code as it is now", () => {
  const red = "==== 1 failed, 9 passed in 1.0s ====";
  const green = "==== 10 passed in 1.0s ====";
  const state = (dir) => testState(loadProject(dir));

  test("no run, a green run, an edit after it", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(state(dir), "stale", "the project has a gate row, and no run yet");
    recordTestRun(dir, "pytest", green);
    assert.equal(state(dir), "green");
    write(dir, { "a.py": SAFE + "# edit\n" });
    assert.equal(state(dir), "stale");
  });

  test("a red run of one suite stays red after a green run of another; the same command green clears it", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest tests/a", red);
    recordTestRun(dir, "pytest tests/b", green);
    assert.equal(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)).failed, 1, "the grade reads the red run");
    recordTestRun(dir, "pytest tests/a", green);
    assert.equal(state(dir), "green");
  });

  test("an edit after a red run makes it stale, and a green run then is green", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest tests/a", red);
    write(dir, { "a.py": SAFE + "# fix\n" });
    assert.equal(state(dir), "stale");
    recordTestRun(dir, "pytest tests/b", green);
    assert.equal(state(dir), "green");
  });

  test("a commit, staging, and a text file change nothing; a new or a deleted source file does", () => {
    const dir = repo({ "a.py": SAFE, "b.py": SAFE });
    write(dir, { "a.py": SAFE + "# work\n" });
    recordTestRun(dir, "pytest", green);
    write(dir, { "README.md": "x\n" });
    git(dir, "add", "-A");
    assert.equal(state(dir), "green");
    git(dir, "commit", "-qm", "work");
    assert.equal(state(dir), "green");
    write(dir, { "new.py": SAFE });
    assert.equal(state(dir), "stale");
    rmSync(join(dir, "new.py"));
    assert.equal(state(dir), "green");
    rmSync(join(dir, "b.py"));
    assert.equal(state(dir), "stale");
  });

  test("a cut run: red when a failure is visible, else it does not count as a run", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest | tail -1", "nothing\n");
    assert.equal(state(dir), "stale");
    recordTestRun(dir, "pytest | tail -2", "FAILED tests/x.py::t\n");
    assert.equal(state(dir), "red");
  });

  test("a project with no test row and no run has no test state", () => {
    const dir = repo({ "a.py": SAFE, "AGENTS.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `lint` | `x` | |\n" });
    assert.equal(state(dir), "none");
  });
});

// Seen 2026-11-30: the pane showed "1 failing test" while both suites passed. One command ran a suite red and then
// green (test first), the counts were added up, and no later green run with another text cleared it.
describe("test runs: one result for each step of a command", () => {
  const state = (dir) => testState(loadProject(dir));
  const bun = (pass, fail) => ` ${pass} pass\n ${fail} fail\n`;
  const node = (pass, fail) => `ℹ pass ${pass}\nℹ fail ${fail}\n`;
  const setup = () => {
    // No gate row here: with one, only a run of the gate counts (round 6).
    const dir = repo({ "a.py": SAFE, "mods/m/x.ts": "export const x = 1;\n", "hooks/h.test.mjs": "//\n" });
    write(dir, { "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") });
    return dir;
  };

  test("the same step two times: the last run counts", () => {
    const dir = setup();
    recordTestRun(dir, "(cd mods/m && claude plugin test . 2>&1 | grep pass)\npython3 - <<'E'\nx\nE\ncd mods/m && claude plugin test . 2>&1 | grep pass; npx tsc", bun(80, 1) + bun(101, 0));
    assert.equal(state(dir), "green");
    assert.deepEqual([lastTestRun(loadProject(dir)).passed, lastTestRun(loadProject(dir)).failed], [101, 0]);
  });

  // Seen 2026-11-30: red, green, and a third run whose `grep` hid its summary gave "226 pass, 2 fail".
  test("the same step three times, one summary hidden: the last summary counts", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . | grep pass; claude plugin test . | grep pass; claude plugin test . | grep -A12 '(fail)'", bun(112, 2) + bun(114, 0));
    assert.deepEqual([state(dir), lastTestRun(loadProject(dir)).passed, lastTestRun(loadProject(dir)).failed], ["green", 114, 0]);
  });

  test("the same step three times, the last summary is red: red", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . ; claude plugin test . ; claude plugin test . > out.txt", bun(114, 0) + bun(112, 2));
    assert.equal(state(dir), "red");
  });

  test("green and then red in one command is red", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . ; claude plugin test .", bun(5, 0) + bun(4, 1));
    assert.equal(state(dir), "red");
  });

  test("two suites in one command: each has its own counts, and one red is red", () => {
    const dir = setup();
    recordTestRun(dir, "node --test hooks/*.test.mjs 2>&1 | grep -E pass; (cd mods/m && claude plugin test . | tail -2)", node(9, 0) + bun(4, 1));
    assert.equal(state(dir), "red");
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "green", "other text, the same step in the same folder");
  });

  test("the same step in another folder does not clear it", () => {
    const dir = setup();
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(4, 1));
    recordTestRun(dir, "claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "red");
  });

  test("a green run of a whole folder or of everything clears a red run of one file", () => {
    for (const wide of ["node --test hooks/*.test.mjs skills/x/*.test.mjs", "node --test"]) {
      const dir = setup();
      recordTestRun(dir, "node --test --test-name-pattern 'one' hooks/h.test.mjs", node(0, 1));
      recordTestRun(dir, wide, node(9, 0));
      assert.equal(state(dir), "green", wide);
    }
  });

  test("a green run of one file, or with a name filter, does not clear a wider red run", () => {
    for (const small of ["node --test hooks/h.test.mjs", "node --test --test-name-pattern one hooks/*.test.mjs", "node --test other/*.test.mjs"]) {
      const dir = setup();
      recordTestRun(dir, "node --test hooks/*.test.mjs", node(8, 1));
      recordTestRun(dir, small, node(1, 0));
      assert.equal(state(dir), "red", small);
    }
  });

  test("a loop can run several suites in one step: the counts are added up, so a red one is never lost", () => {
    const dir = setup();
    recordTestRun(dir, "for i in 1 2; do node --test hooks/*.test.mjs | grep -E pass; done", node(8, 1) + node(9, 0));
    assert.equal(state(dir), "red");
  });

  test("more summaries than different steps: they are added up, so a red one is never lost", () => {
    const dir = setup();
    recordTestRun(dir, "node --test a.test.mjs; node --test b.test.mjs", node(1, 1) + node(2, 0) + node(3, 0));
    assert.equal(state(dir), "red");
  });

  test("one of two steps lost its summary: that step is not counted, the other is", () => {
    const dir = setup();
    recordTestRun(dir, "node --test hooks/*.test.mjs > out.txt; claude plugin test . | tail -2", bun(5, 0));
    assert.equal(state(dir), "green");
    assert.equal(lastTestRun(loadProject(dir)).passed, 5);
  });

  test("the folder of the shell after the command gives the same step", () => {
    const dir = setup();
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(4, 1));
    recordTestRun(join(dir, "mods/m"), "cd mods/m && claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "green");
  });
});

// Round 2 of the one-owner plan: the pane decided the gate status from the tool's error flag, so `test | tail` was a
// green gate next to a red tests row. The kit decides it from the counts, else from the exit code when it is the test's.
describe("test runs: the exit code", () => {
  const state = (dir) => testState(loadProject(dir));
  const rowed = () => repo({ "a.py": SAFE, "AGENTS.local.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `gate:fast` | `make fast` | |\n| `test-db:copy` | `createdb x` | |\n" });
  const run = (dir, command, exit, output = "ok\n") => recordTestRun(dir, command, output, { exit });

  test("a gate that prints no summary is green on exit 0 and red on another", () => {
    const dir = rowed();
    run(dir, "cd . && make fast", "ok");
    assert.equal(state(dir), "green");
    run(dir, "make fast", "failed", "boom\n");
    assert.equal(state(dir), "red");
    assert.match(main(["grade"], dir).grade.overall?.cappedBy?.join() ?? "failing tests", /failing tests/);
  });

  test("the exit code of a pipe, a list or a group is not the test's", () => {
    for (const command of ["make fast | tail -3", "make fast; echo done", "make fast || true", "(make fast) && echo x | cat", "make fast &", "make fast\necho x"]) {
      const dir = rowed();
      run(dir, command, "ok");
      assert.equal(state(dir), "stale", command);
    }
  });

  test("a failed exit with a green summary is red: a crash after the tests, a coverage limit", () => {
    const dir = rowed();
    run(dir, "pytest", "failed", "==== 3 passed in 0.1s ====\nFAIL Required test coverage of 90% not reached\n");
    assert.equal(state(dir), "red");
  });

  test("a failed command with more steps does not say which one failed: the counts stand", () => {
    const dir = rowed();
    write(dir, { "AGENTS.md": agents().replace(/.*gate:fast.*\n/, ""), "AGENTS.local.md": "" });
    run(dir, "pytest && npm run lint", "failed", "==== 3 passed in 0.1s ====\n");
    assert.equal(state(dir), "green");
  });

  test("no exit (a background run, an interrupt): a run without a summary does not count", () => {
    const dir = rowed();
    run(dir, "make fast", null);
    assert.equal(state(dir), "stale");
  });

  test("a row that is not a gate or a test is no test run", () => {
    const dir = rowed();
    assert.equal(run(dir, "createdb x", "ok"), null);
  });

  // Seen 2026-11-30: a pane test of 2 s was recorded with 59 s, the time of the whole call.
  test("the time of a run is the runner's own time, not the time of the whole command", () => {
    const ms = (command, output) => {
      const dir = rowed();
      return recordTestRun(dir, command, output, { exit: "ok", ms: 59000 }).ms;
    };
    assert.equal(ms("npx tsc --noEmit && claude plugin test .", " 5 pass\n 0 fail\nRan 5 tests across 1 files. [2.10s]\n"), 2100);
    assert.equal(ms("npx tsc; node --test a.test.mjs", "ℹ pass 5\nℹ fail 0\nℹ duration_ms 213.6\n"), 214);
    assert.equal(ms("npx tsc; node --test a.test.mjs", "# pass 5\n# fail 0\n# duration_ms 50\n"), 50);
    assert.equal(ms("ruff check && pytest", "==== 3 passed in 1.20s ====\n"), 1200);
    assert.equal(ms("npx tsc; vitest run", "      Tests  3 passed (3)\n   Duration  812ms (transform 1ms)\n"), 812);
    assert.equal(ms("npx tsc; jest", "Tests:       3 passed, 3 total\nTime:        1.5 s, estimated 2 s\n"), 1500);
    assert.equal(ms("node --test a.test.mjs; node --test a.test.mjs", "ℹ pass 5\nℹ fail 0\nℹ duration_ms 100\nℹ pass 5\nℹ fail 0\nℹ duration_ms 200\n"), 200);
  });

  test("a run that prints no time has the command's time only when it is the only step", () => {
    const ms = (command) => recordTestRun(rowed(), command, "ok\n", { exit: "ok", ms: 59000 }).ms;
    assert.equal(ms("cd . && make fast | tail -3"), 59000);
    assert.equal(ms("npm ci && make fast"), undefined);
  });

  test("the grade carries the state, the time and the command for the pane", () => {
    const dir = rowed();
    recordTestRun(dir, "make fast", "ok\n", { exit: "ok", ms: 1234 });
    const tests = () => main(["grade"], dir).grade.tests;
    assert.deepEqual([tests().command, tests().state, tests().ms], ["gate:fast", "green", 1234]);
    write(dir, { "a.py": SAFE + "# x\n" });
    assert.equal(tests().state, "stale");
  });
});

// Seen 2026-11-30: a green run in a scratch clone counted for this repository, and the commit gate reads the state.
describe("test runs: the repository of the run", () => {
  const green = "==== 3 passed in 0.1s ====";
  const state = (dir) => testState(loadProject(dir));
  const two = () => [repo({ "a.py": SAFE, "sub/b.py": SAFE }), repo({ "a.py": SAFE })];

  test("a run in another repository counts there, and not here", () => {
    const [here, there] = two();
    recordTestRun(here, `cd ${there} && pytest`, green);
    assert.deepEqual([state(here), state(there)], ["stale", "green"]);
  });

  test("a run in a subfolder counts here; a nested checkout is another repository", () => {
    const [here] = two();
    recordTestRun(here, "cd sub && pytest", green);
    assert.equal(state(here), "green");
    const [other] = two();
    mkdirSync(join(other, "nested"));
    git(join(other, "nested"), "init", "-q");
    recordTestRun(other, "cd nested && pytest", green);
    assert.equal(state(other), "stale");
  });

  test("a folder that is not known (a variable, a command, home, or gone) counts nowhere", () => {
    for (const target of ['"$C/repo"', "$DIR", "$(mktemp -d)", "~/x", "no-such-folder"]) {
      const [here] = two();
      recordTestRun(here, `cd ${target} && pytest`, green);
      assert.equal(state(here), "stale", target);
    }
  });

  test("one command with a run here and a run there: each counts in its own repository", () => {
    const [here, there] = two();
    recordTestRun(here, `pytest; cd ${there} && pytest`, `${green}\n==== 1 failed in 0.1s ====`);
    assert.deepEqual([state(here), state(there)], ["green", "red"]);
  });
});

// Review 0.4.0, lane 2, F1: a run whose output shows errors was green.
describe("a run with errors and no failed test", () => {
  const state = (dir) => testState(loadProject(dir));
  const plain = () => repo({ "a.py": SAFE, "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") });

  test("files that did not load, errors and cancelled tests are red", () => {
    for (const [command, output] of [
      ["pytest 2>&1 | tail -5", "==== 3 passed, 2 errors in 0.50s ====\n"],
      ["npx jest 2>&1 | tail -20", "Test Suites: 1 failed, 1 passed, 2 total\nTests:       5 passed, 5 total\n"],
      ["go test -v ./... 2>&1 | tail -20", "--- PASS: TestA (0.00s)\nok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n"],
    ]) {
      const dir = plain();
      recordTestRun(dir, command, output, { exit: "ok" });
      assert.equal(state(dir), "red", command);
    }
  });

  test("a real node run with a cancelled test is red", () => {
    const dir = plain();
    write(dir, { "a.test.mjs": "import { test } from 'node:test';\ntest('ok', () => {});\ntest('slow', { timeout: 50 }, () => new Promise((r) => setTimeout(r, 400)));\n" });
    const r = spawnSync("sh", ["-c", "node --test 2>&1 | tail -30"], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.match(r.stdout, /cancelled 1/);
    recordTestRun(dir, "node --test 2>&1 | tail -30", r.stdout, { exit: "ok" });
    assert.equal(state(dir), "red");
  });

  test("a staged part whose run does not count is not green", () => {
    const dir = plain();
    const project = loadProject(dir);
    const staged = (command, output) => recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: 0, dir });
    assert.equal(staged("pytest | tail -1", "cut\n"), "partial");
    assert.equal(staged("pytest | tail -1", "==== 3 passed in 0.1s ====\n"), "green");
  });
});

// Review 0.4.0, lane 2, F2 (D-20261201-53a2): a lint part of a gate row counted as a run of the gate.
describe("a part of a gate row", () => {
  const state = (dir) => testState(loadProject(dir));
  const gate = (row, key = "gate:fast") => repo({ "a.py": SAFE, "AGENTS.md": `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`${key}\` | ${row} | |\n` });
  const README_ROW = "`pnpm lint && pnpm tsc --noEmit && vitest run`";
  const afterRun = (row, command, output = "ok\n", key = undefined) => {
    const dir = gate(row, key);
    recordTestRun(dir, command, output, { exit: "ok" });
    return state(dir);
  };
  const staged = (row, command, output = "ok\n") => {
    const dir = gate(row);
    const project = loadProject(dir);
    return recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: 0, dir });
  };

  test("a part that is no runner and prints no summary does not make the code tested", () => {
    assert.equal(afterRun(README_ROW, "pnpm lint"), "stale");
    assert.equal(afterRun(README_ROW, "pnpm lint && pnpm tsc --noEmit"), "stale");
    assert.equal(afterRun("`./lint.sh` and `./unit.sh`", "./lint.sh"), "stale");
    assert.equal(afterRun("`pnpm lint && vitest run`", "pnpm lint", "ok\n", "test"), "stale", "a test row, in a project without a gate row");
    assert.equal(staged(README_ROW, "pnpm lint"), "partial");
  });

  test("a part that is a known runner or prints a summary does", () => {
    assert.equal(afterRun(README_ROW, "vitest run"), "green");
    assert.equal(afterRun("`pnpm lint && pnpm vitest run`", "pnpm vitest run", " Test Files  1 passed (1)\n      Tests  3 passed (3)\n"), "green");
    assert.equal(staged(README_ROW, "vitest run"), "green");
  });

  test("the whole row in one command always does", () => {
    assert.equal(afterRun(README_ROW, "pnpm lint && pnpm tsc --noEmit && vitest run"), "green");
    assert.equal(afterRun("`./lint.sh && ./unit.sh`", "./lint.sh && ./unit.sh"), "green");
    assert.equal(staged("`./lint.sh && ./unit.sh`", "./lint.sh && ./unit.sh"), "green");
    assert.equal(afterRun("`./gate.sh`", "./gate.sh"), "green", "a row of one command");
    assert.equal(afterRun("`cd . && ./gate.sh`", "cd . && ./gate.sh"), "green", "a folder is no part");
    assert.equal(afterRun("`uv run ./lint.sh && CI=1 ./unit.sh`", "uv run ./lint.sh && CI=1 ./unit.sh"), "green");
  });

  test("a part that fails is red", () => {
    const dir = gate(README_ROW);
    recordTestRun(dir, "pnpm lint", "boom\n", { exit: "failed" });
    assert.equal(state(dir), "red");
  });

  test("a green part does not clear a red run of another part", () => {
    const dir = gate("`./lint.sh && ./unit.sh`");
    recordTestRun(dir, "./unit.sh", "boom\n", { exit: "failed" });
    recordTestRun(dir, "./lint.sh", "ok\n", { exit: "ok" });
    assert.equal(state(dir), "red");
  });

  test("a command that only starts with the text of a row is not the row", () => {
    assert.equal(afterRun("`npm run test`", "npm run test:unit"), "stale");
    assert.equal(afterRun("`make test`", "make test-lint"), "stale");
    assert.equal(afterRun("`make test`", "make test V=1"), "green");
    assert.equal(afterRun("`make test PATHS=<paths>`", "make test PATHS=src"), "green");
  });
});

// Review 0.4.0, lane 2, F3 (D-20261201-4745).
describe("a run of a part, or of no test, and a red run", () => {
  const state = (dir) => testState(loadProject(dir));
  const redRepo = (command, dir = repo({ "a.py": SAFE, "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") })) => {
    recordTestRun(dir, command, "x\n", { exit: "failed" });
    assert.equal(state(dir), "red");
    return dir;
  };

  test("it does not clear the red run", () => {
    for (const [red, green, output] of [
      ["npx jest", "npx jest --testPathPattern=invoice", "Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\n"],
      ["pytest", "pytest --collect-only -q", "12 tests collected in 0.01s\n"],
      ["cargo test", "cargo test --package=core", "test result: ok. 2 passed; 0 failed\n"],
      ["npm test", "npm test --workspace=packages/a", "Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\n"],
      ["pytest", "pytest --ignore=tests/broken", "==== 3 passed in 0.1s ====\n"],
      ["pytest", "pytest --version", "pytest 8\n"],
      ["node --test a.test.mjs", "node --test", "ℹ pass 0\nℹ fail 0\n"],
    ]) {
      const dir = redRepo(red);
      recordTestRun(dir, green, output, { exit: "ok" });
      assert.equal(state(dir), "red", green);
    }
  });

  test("a run with the same text clears it only when it says something", () => {
    const dir = redRepo("pytest --runslow");
    recordTestRun(dir, "pytest --runslow | tail -1", "cut\n", { exit: "ok" });
    assert.equal(state(dir), "red", "the output was cut");
    recordTestRun(dir, "pytest --runslow", "==== 3 passed in 0.1s ====\n", { exit: "ok" });
    assert.equal(state(dir), "green");
  });

  test("--help with text that looks like a summary is no run of the project", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(recordTestRun(dir, "cargo test --help", "ℹ pass 1\nℹ fail 0\n", { exit: "ok", ms: 20 }), null);
    assert.equal(lastTestRun(loadProject(dir)), null);
    assert.equal(state(dir), "stale");
  });
});

// D-20261201-86b1: with the whole change staged, a green verify-staged run was ignored and the gate said stale.
// D-20261201-dfbb adds `coverage` to the state of the staged part.
describe("the staged part is the whole change", () => {
  const VERIFY = fileURLToPath(new URL("../../commit-blocks/scripts/verify-staged.mjs", import.meta.url));
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
  const staged = (dir) => stagedTestState(loadProject(dir));
  const verify = (dir) => spawnSync("node", [VERIFY, "node --test"], { cwd: dir, encoding: "utf8", env });
  const work = () => {
    const dir = repo({ "a.test.mjs": "import { test } from 'node:test';\ntest('a', () => {});\n", "AGENTS.md": agents().replace("pytest", "node --test") });
    write(dir, { "b.mjs": "export const b = 1;\n" });
    git(dir, "add", "-A");
    return dir;
  };

  test("a green run on it makes it green; an edit after it does not", () => {
    const dir = work();
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
    assert.equal(verify(dir).status, 0);
    assert.deepEqual(staged(dir), { state: "green", isPart: false, coverage: "whole" });
    write(dir, { "b.mjs": "export const b = 2;\n" });
    git(dir, "add", "-A");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
  });

  test("a red run in the working folder on the same code stays red", () => {
    const dir = work();
    verify(dir);
    recordTestRun(dir, "node --test", "ℹ pass 1\nℹ fail 1\n");
    assert.deepEqual(staged(dir), { state: "red", isPart: false, coverage: null });
  });

  test("a part run, or a run that is not green, changes nothing", () => {
    const dir = work();
    const project = loadProject(dir);
    const record = (command, output, exit) => recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit, dir });
    assert.equal(record("pytest", "==== 1 passed in 0.1s ====\n", 0), "partial");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
    assert.equal(record("node --test", "boom\n", 1), "red");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
  });
});
