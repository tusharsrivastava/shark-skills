import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PY, VITEST, NODE, project, gate, state, coverage, both, ok, fail, recordFile } from "./health-coverage.fixture.mjs";
import { git, write, SAFE } from "./health.fixture.mjs";
import { lastTestRun, loadProject, main, recordStagedRun, stagedFingerprint, stagedTestState } from "./health.mjs";

// Architecture report of round 2, sections 2.3 and 9: the rows T1 to T26 and G1a to G1c.
describe("what a test run covers", () => {
  describe("T1: a green run of one quoted path does not clear another", () => {
    for (const [red, green, output] of [
      ["pytest 'tests/test_a.py::test_x[1]'", "pytest 'tests/test_b.py::test_y'", PY],
      ['npx vitest run "src/b.test.ts"', 'npx vitest run "src/a.test.ts"', VITEST],
      ["node --test 'a/**/*.test.mjs'", "node --test 'b/**/*.test.mjs'", NODE],
    ])
      test(red, () => {
        const dir = project();
        fail(dir, red, "x\n");
        ok(dir, green, output);
        assert.equal(state(dir), "red");
      });
    test("a green quoted file clears a red test in it", () => {
      const dir = project();
      fail(dir, "pytest 'tests/a.py::t[1]'");
      ok(dir, "pytest 'tests/a.py'");
      assert.equal(state(dir), "green");
    });
  });

  test("T2: a name that only starts with test is no runner", () => {
    for (const command of ["make testdata", "make checksum", "npm run testbed:up", "yarn testcontainers"]) {
      const dir = project();
      assert.equal(ok(dir, command, "done\n"), null, command);
      assert.equal(state(dir), "none", command);
    }
  });

  test("T3: a suffixed part of a row counts only with a summary (D-20261201-4efe)", () => {
    for (const [row, part] of [["make check-format && make test", "make check-format"], ["npm run test:types && npm run test:unit", "npm run test:types"]]) {
      const dir = gate(row);
      ok(dir, part, "ok\n");
      assert.equal(state(dir), "stale", part);
      ok(dir, part, NODE);
      assert.equal(state(dir), "green", `${part} with a summary`);
      const whole = gate(row);
      ok(whole, row, "ok\n");
      assert.equal(state(whole), "green", row);
    }
  });

  test("T4: a failure with no test result is cleared by the whole gate (D-20261201-afc1)", () => {
    for (const [row, bad, output, good] of [
      ["npm test", "npm test -- --watchAll=false", "CACError: Unknown option `--watchAll`\n", VITEST],
      ["pytest", "pytest --timeout=60", "error: unrecognized arguments: --timeout=60\n", PY],
      ["npx vitest run", "npx vitest run --threads=false", "CACError: Unknown option `--threads`\n", VITEST],
    ]) {
      const dir = gate(row);
      fail(dir, bad, output);
      assert.equal(state(dir), "red", bad);
      ok(dir, row, good);
      assert.deepEqual(both(dir), ["green", "whole"], bad);
    }
  });

  test("T4: a run of a part does not clear a failure with no test result", () => {
    const dir = gate("pytest");
    fail(dir, "pytest --timeout=60", "error: unrecognized arguments\n");
    ok(dir, "pytest tests/a.py");
    assert.equal(state(dir), "red");
  });

  test("T5: a red run with counts and an unknown flag needs the same text (D-20261201-4745)", () => {
    const dir = gate("pytest");
    fail(dir, "pytest --runslow");
    ok(dir, "pytest");
    assert.equal(state(dir), "red");
    ok(dir, "pytest --runslow");
    assert.equal(state(dir), "green");
  });

  test("T6: the same idle command clears its own red run", () => {
    const dir = project();
    const build = "go test -c -o /tmp/x ./pkg";
    fail(dir, build, "boom\n");
    assert.equal(state(dir), "red");
    ok(dir, build, "");
    assert.notEqual(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)), null, "the grade shows no failing run");
  });

  test("T6: an idle run clears no other red run, and the grade still shows that one", () => {
    const dir = project();
    fail(dir, "pytest");
    fail(dir, "go test -c ./pkg", "boom\n");
    ok(dir, "go test -c ./pkg", "");
    assert.equal(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)).command, "pytest");
  });

  // D-20261201-dfbb: green stays green for a narrowed run; only the coverage says that it is partial.
  test("T7: a narrowed green run is green and partial", () => {
    for (const row of [null, "pytest"])
      for (const command of ["pytest -k one", "pytest tests/test_a.py", "pytest 'tests/test_a.py'"]) {
        const dir = row ? gate(row) : project();
        ok(dir, command);
        assert.deepEqual(both(dir), ["green", "partial"], `${command} with row ${row}`);
      }
    for (const row of [null, "npm test"]) {
      const dir = row ? gate(row) : project();
      ok(dir, "npm test -- -t one", VITEST);
      assert.deepEqual(both(dir), ["green", "partial"], `npm with row ${row}`);
    }
  });

  test("T7: a narrowed green run without a path clears no red run of the rest", () => {
    const dir = gate("pytest");
    fail(dir, "pytest tests/a.py");
    ok(dir, "pytest -k one");
    assert.equal(state(dir), "red");
  });

  test("T8: harmless flags keep a run whole", () => {
    const dir = gate("pytest");
    ok(dir, "pytest -q");
    assert.deepEqual(both(dir), ["green", "whole"]);
    const bare = project();
    ok(bare, "npx vitest run --coverage", VITEST);
    assert.deepEqual(both(bare), ["green", "whole"]);
  });

  test("T8: the paths and the filters of a row belong to the row", () => {
    for (const row of ['pytest -m "not integration" tests', "node --test hooks/*.test.mjs", "cd . && uv run pytest", "CI=1 X=2 pytest"]) {
      const dir = gate(row);
      ok(dir, row, row.startsWith("node") ? NODE : PY);
      assert.deepEqual(both(dir), ["green", "whole"], row);
    }
  });

  test("a red run of more paths than the row stays red after the row", () => {
    const dir = gate("node --test hooks/*.test.mjs");
    fail(dir, "node --test hooks/*.test.mjs skills/x.test.mjs", "ℹ pass 1\nℹ fail 1\n");
    ok(dir, "node --test hooks/*.test.mjs", NODE);
    assert.equal(state(dir), "red");
  });

  test("T9: a known runner that is a part of the row counts (D-20261201-53a2)", () => {
    const dir = gate("make lint && pytest");
    ok(dir, "pytest");
    assert.equal(state(dir), "green");
  });

  test("T10: the whole row in one command counts", () => {
    const dir = gate("make lint && pytest");
    ok(dir, "make lint && pytest");
    assert.deepEqual(both(dir), ["green", "whole"]);
  });

  test("T11: an env assignment that can narrow is unknown", () => {
    const dir = project();
    fail(dir, "pytest");
    ok(dir, "PYTEST_ADDOPTS=--co pytest");
    assert.equal(state(dir), "red");
    const alone = project();
    ok(alone, "PYTEST_ADDOPTS=--co pytest");
    assert.deepEqual(both(alone), ["green", "partial"]);
  });

  test("T12: CI and NODE_ENV change no scope", () => {
    for (const env of ["CI=1", "NODE_ENV=test TZ=UTC", 'LANG="C x"']) {
      const dir = gate("npm test");
      fail(dir, "npm test", "FAIL src/a.test.ts\n");
      ok(dir, `${env} npm test`, VITEST);
      assert.deepEqual(both(dir), ["green", "whole"], env);
    }
  });

  test("T13: the whole run clears a red part", () => {
    const dir = project();
    fail(dir, "pytest tests/a.py");
    ok(dir, "pytest");
    assert.deepEqual(both(dir), ["green", "whole"]);
  });

  test("T14: a green folder clears a red file in it (D-20261201-dfbb)", () => {
    for (const folder of ["tests/", "tests"]) {
      const dir = project();
      fail(dir, "pytest tests/a.py");
      ok(dir, `pytest ${folder}`);
      assert.deepEqual(both(dir), ["green", "partial"], folder);
    }
  });

  describe("T15: a run of 0 tests is not green (D-20261201-7580)", () => {
    const NONE = "ℹ pass 0\nℹ fail 0\n";
    test("a gate row", () => {
      const dir = gate("node --test");
      ok(dir, "node --test", NONE);
      assert.deepEqual(both(dir), ["stale", null]);
    });
    test("a gate row with a lint part: the lint does not stand for the tests", () => {
      const dir = gate("make lint && node --test");
      ok(dir, "make lint && node --test", NONE);
      assert.deepEqual(both(dir), ["stale", null]);
    });
    test("a staged part", () => {
      const dir = gate("node --test");
      const here = loadProject(dir);
      const state = recordStagedRun(here, { code: stagedFingerprint(here), command: "node --test", output: NONE, exit: 0, dir });
      assert.equal(state, "partial");
      assert.equal(stagedTestState(here).state, "stale");
    });
  });

  test("T16: an old record without scope reads as partial", () => {
    const dir = gate("pytest");
    ok(dir, "pytest");
    const record = JSON.parse(readFileSync(recordFile(dir), "utf8"));
    for (const run of Object.values(record.runs)) delete run.scope;
    writeFileSync(recordFile(dir), JSON.stringify(record));
    assert.deepEqual(both(dir), ["green", "partial"]);
  });

  test("T17: pnpm and yarn give flags after test to the script", () => {
    for (const tool of ["pnpm", "yarn"]) {
      const dir = gate(`${tool} test`);
      ok(dir, `${tool} test -v`, VITEST);
      assert.equal(state(dir), "green", tool);
      fail(dir, `${tool} test -v`, "FAIL src/a.test.ts\n");
      ok(dir, `${tool} test -v`, VITEST);
      assert.equal(state(dir), "green", `${tool} again`);
    }
  });

  describe("a row with a placeholder", () => {
    const scoped = () => project(["gate:scoped", "pytest <paths>"]);
    test("T18: a scoped run of other paths does not clear a red one", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests/b.py");
      assert.equal(state(dir), "red");
    });
    test("T19: quoted scoped paths are compared as paths", () => {
      const dir = scoped();
      fail(dir, "pytest 'tests/a/**'");
      ok(dir, "pytest 'tests/b/**'");
      assert.equal(state(dir), "red");
    });
    test("T20: the same scoped run clears itself", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests/a.py");
      assert.deepEqual(both(dir), ["green", "partial"]);
    });
    test("T21: a scoped run of the folder clears a file in it", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests");
      assert.deepEqual(both(dir), ["green", "partial"]);
    });
    test("T22: an open row value is a path, not the whole row", () => {
      for (const [row, a, b] of [["make test-<pkg>", "make test-a", "make test-b"], ["./t.sh PATHS=<paths>", "./t.sh PATHS=a", "./t.sh PATHS=b"], ["./t.sh 'x'/<p>", "./t.sh x/a", "./t.sh x/b"]]) {
        const dir = project(["gate:pkg", row]);
        fail(dir, a, "boom\n");
        ok(dir, b, "ok\n");
        assert.equal(state(dir), "red", row);
        ok(dir, a, "ok\n");
        assert.deepEqual(both(dir), ["green", "partial"], row);
      }
    });
    test("T22b: the whole gate and a scoped run of the same runner", () => {
      const dir = project(["gate:fast", "pytest"], ["gate:scoped", "pytest <paths>"]);
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest");
      assert.deepEqual(both(dir), ["green", "whole"]);
    });
  });

  describe("the row of a step is the longest row that the step starts with", () => {
    const FAST = ["gate:fast", "npx vitest run"];
    const E2E = ["gate:e2e", "npx vitest run --config e2e.config.ts"];
    for (const rows of [[FAST, E2E], [E2E, FAST]])
      test(`a red e2e run is not cleared by the fast run (${rows[0][0]} first)`, () => {
        const dir = project(...rows);
        fail(dir, E2E[1], "boom\n");
        assert.equal(state(dir), "red");
        ok(dir, FAST[1], VITEST);
        assert.equal(state(dir), "red");
        ok(dir, E2E[1], VITEST);
        assert.equal(state(dir), "green");
      });

    test("a second row with the same start is whole", () => {
      const dir = project(["gate:fast", "pytest"], ["gate:slow", "pytest --runslow"]);
      ok(dir, "pytest --runslow");
      assert.deepEqual(both(dir), ["green", "whole"]);
    });
  });

  describe("a red cargo or mocha run with a result is not cleared by the whole row", () => {
    for (const [row, red, output, green] of [
      ["cargo test", "cargo test --all-features", "test result: FAILED. 1 passed; 1 failed; 0 ignored\n", "test result: ok. 2 passed; 0 failed; 0 ignored\n"],
      ["mocha", "mocha --config slow.json", "  3 passing (12ms)\n  1 failing\n", "  4 passing (3ms)\n"],
    ])
      test(red, () => {
        const dir = gate(row);
        fail(dir, red, output);
        ok(dir, row, green);
        assert.equal(state(dir), "red");
      });
  });

  // Review of 0480aad, lane 2 F2: another row that holds one command of the whole row.
  describe("the whole row in one command, next to a row with one of its commands", () => {
    const WHOLE = "bundle exec rubocop && bundle exec rspec";
    for (const other of [["test", "bundle exec rspec"], ["gate:full", "bundle exec rubocop && bundle exec rspec spec/unit"]])
      for (const isFirst of [true, false])
        test(`${other[0]} ${isFirst ? "first" : "last"}: a green run of the row is whole`, () => {
          const rows = [["gate:fast", WHOLE]];
          const dir = project(...(isFirst ? [other, ...rows] : [...rows, other]));
          ok(dir, WHOLE, "12 examples, 0 failures\n");
          assert.deepEqual(both(dir), ["green", "whole"]);
        });

    test("a command of the row alone, or with a longer row in its place, is not the whole row", () => {
      const alone = project(["gate:fast", "tox && tox -e e2e"]);
      ok(alone, "tox -e e2e", "ok\n");
      assert.notEqual(coverage(alone), "whole");
      const longer = project(["gate:fast", "ruff . && tox"], ["test", "tox -e e2e"]);
      ok(longer, "ruff . && tox -e e2e", "ok\n");
      assert.notEqual(coverage(longer), "whole");
    });
  });

  test("a passing run with a line that starts with a count of failing things is green", () => {
    for (const [command, output] of [
      ["npx mocha", "  retry\n    2 failing requests\n      ✔ are retried\n\n  1 passing (10ms)\n"],
      ["npm test", "1 failing health check, retried\n  3 passing (10ms)\n"],
      ["make test", "3 failing tests are in quarantine\nok\n"],
    ]) {
      const dir = gate(command);
      ok(dir, command, output);
      assert.equal(state(dir), "green", command);
    }
    for (const end of ["", "  ", "\r"]) {
      const dir = gate("npx mocha");
      fail(dir, "npx mocha --config slow.json", `  3 passing\n  1 failing${end}\n`);
      ok(dir, "npx mocha", "  3 passing\n");
      assert.equal(state(dir), "red", JSON.stringify(end));
    }
  });

  describe("a suffixed script name", () => {
    for (const command of ["npm run test:types", "make check-x"])
      for (const rows of [[], [["test", "pytest"]]])
        test(`${command} with no summary is stale (${rows.length} rows)`, () => {
          const dir = project(...rows);
          ok(dir, command, "ok\n");
          assert.equal(state(dir), "stale");
        });

    test("a suffixed name with counts, and a plain name, stay green", () => {
      const dir = project(["test", "pytest"]);
      ok(dir, "npm run test:types", NODE);
      assert.deepEqual(both(dir), ["green", "partial"]);
      const plain = project(["test", "pytest"]);
      ok(plain, "npm test", "ok\n");
      assert.deepEqual(both(plain), ["green", "whole"]);
    });
  });

  test("T23: one whole run makes the coverage whole", () => {
    const dir = gate("pytest");
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "partial");
    ok(dir, "pytest");
    assert.equal(coverage(dir), "whole");
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "whole");
  });

  test("T24: coverage reads only runs of this code", () => {
    const dir = gate("pytest");
    ok(dir, "pytest");
    write(dir, { "a.py": SAFE + "# edit\n" });
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "partial");
  });

  test("T25: coverage exists only for green", () => {
    const tests = (dir) => main(["grade"], dir).grade.tests;
    const none = project();
    assert.deepEqual(both(none), ["none", null]);
    const dir = gate("pytest");
    assert.deepEqual(both(dir), ["stale", null]);
    fail(dir, "pytest");
    assert.deepEqual(both(dir), ["red", null]);
    assert.equal("coverage" in tests(dir), false);
    write(dir, { "a.py": SAFE + "# edit\n" });
    assert.deepEqual(both(dir), ["stale", null]);
    assert.equal("coverage" in tests(dir), false);
  });

  test("T26: a staged run carries its coverage", () => {
    const dir = gate("pytest");
    write(dir, { "a.py": SAFE + "# staged\n" });
    git(dir, "add", "-A");
    write(dir, { "a.py": SAFE + "# working folder\n" });
    const here = loadProject(dir);
    const verify = (command) => recordStagedRun(here, { code: stagedFingerprint(here), command, output: PY, exit: 0, dir });
    const entry = () => Object.values(JSON.parse(readFileSync(join(dir, ".git/shark-health/staged-tests.json"), "utf8")))[0];
    verify("pytest tests/test_a.py");
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "partial" });
    verify("pytest");
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "whole" });
    assert.equal(entry().coverage, "whole");
    verify("npm run lint && make test");
    assert.deepEqual([stagedTestState(here), entry().coverage], [{ state: "green", isPart: true, coverage: "whole" }, "whole"]);
  });

  test("T26: a staged entry of an older kit reads as partial", () => {
    const dir = gate("pytest");
    const here = loadProject(dir);
    recordStagedRun(here, { code: stagedFingerprint(here), command: "pytest", output: PY, exit: 0, dir });
    const file = join(dir, ".git/shark-health/staged-tests.json");
    const entries = JSON.parse(readFileSync(file, "utf8"));
    for (const entry of Object.values(entries)) delete entry.coverage;
    writeFileSync(file, JSON.stringify(entries));
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: false, coverage: "partial" });
  });

  test("T26: the next staged run after an entry of an older kit starts with no runs", () => {
    const dir = gate("pytest");
    write(dir, { "a.py": SAFE + "# staged\n" });
    git(dir, "add", "-A");
    write(dir, { "a.py": SAFE + "# working folder\n" });
    const here = loadProject(dir);
    const file = join(dir, ".git/shark-health/staged-tests.json");
    const code = stagedFingerprint(here);
    recordStagedRun(here, { code, command: "pytest", output: PY, exit: 0, dir });
    writeFileSync(file, JSON.stringify({ [code]: { state: "red", command: "pytest", at: 1 } }));
    assert.deepEqual(stagedTestState(here), { state: "red", isPart: true, coverage: null });
    assert.equal(recordStagedRun(here, { code, command: "pytest tests/a.py", output: PY, exit: 0, dir }), "green");
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))[code].runs).length, 1);
  });
});
