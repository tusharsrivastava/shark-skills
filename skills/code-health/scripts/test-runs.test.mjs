import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { covers, readTestRuns, readTestSteps, rowsOf } from "./test-runs.mjs";

// `npm test` can print any summary, so it reads each format.
const readTestRun = (output) => {
  const { passed, failed, cut, failing } = readTestRuns("npm test", output)[0];
  return cut ? { passed, failed, cut, failing } : { passed, failed };
};
const testCounts = (output) => {
  const run = readTestRun(output);
  return run.cut ? null : run;
};
const testCommand = (command, rows) => readTestRuns(command, "", rows)[0]?.name ?? null;

// Owner decision 2026-11-29: the kit owns the test results and their cap on the grade, so the side pane and
// `health.mjs grade` read one source. These readers moved here from the pane (test-counts.ts).

describe("testCounts", () => {
  test("node --test: the ℹ lines, added up over the files of one command", () => {
    assert.deepEqual(testCounts("ℹ tests 5\nℹ pass 5\nℹ fail 0\n"), { passed: 5, failed: 0 });
    assert.deepEqual(testCounts("ℹ pass 37\nℹ fail 0\nℹ pass 19\nℹ fail 2\n"), { passed: 56, failed: 2 });
  });
  test("pytest, vitest, jest", () => {
    assert.deepEqual(testCounts("==== 3 failed, 120 passed, 2 skipped in 1.20s ===="), { passed: 120, failed: 3 });
    assert.deepEqual(testCounts("======= 42 passed in 0.31s ======="), { passed: 42, failed: 0 });
    assert.deepEqual(testCounts(" Test Files  1 failed | 9 passed (10)\n      Tests  2 failed | 118 passed (120)"), { passed: 118, failed: 2 });
    assert.deepEqual(testCounts("Tests:       2 failed, 118 passed, 120 total"), { passed: 118, failed: 2 });
  });
  test("bun and claude plugin test; go test -v", () => {
    assert.deepEqual(testCounts(" 76 pass\n 0 fail\n"), { passed: 76, failed: 0 });
    assert.deepEqual(testCounts("--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n--- PASS: TestC (0.00s)\nFAIL\n"), { passed: 2, failed: 1 });
  });
  test("TAP (node --test-reporter=tap and other TAP runners): the summary comes last, so `| tail` keeps it", () => {
    // Seen 2026-11-29: `npm test 2>&1 | tail -40` cut Node's spec summary, which sits mid-output on a failure.
    assert.deepEqual(testCounts("not ok 2 - b\n# tests 6\n# suites 4\n# pass 4\n# fail 2\n# cancelled 0\n"), { passed: 4, failed: 2 });
  });
  test("output with no counts: null", () => {
    assert.equal(testCounts("All checks passed!"), null);
    assert.equal(testCounts(""), null);
  });
});

describe("testCommand", () => {
  test("a runner at the start of a step", () => {
    assert.equal(testCommand("cd /repo && time node --test hooks/*.test.mjs 2>&1 | tail -8"), "node --test");
    assert.equal(testCommand("CI=1 npx vitest run src"), "vitest");
    assert.equal(testCommand("uv run pytest -q"), "pytest");
    assert.equal(testCommand("claude plugin test ."), "claude plugin test");
    assert.equal(testCommand("go test ./..."), "go test");
  });
  test("a `## Commands` row: its key", () => {
    assert.equal(testCommand("make fast", [{ key: "gate:fast", command: "make fast" }]), "gate:fast");
  });
  test("a test word inside a cat, a grep or a heredoc is not a test run", () => {
    assert.equal(testCommand("cat test.log | grep 'ℹ pass'"), null);
    assert.equal(testCommand("python3 - <<'PY'\nnode --test x\nPY"), null);
  });
});

// Decision D-20261129-29e5 (2026-11-29): a test run whose summary was cut (`| tail`, `| grep`) is recorded as not
// counted, so an older green run never stands for it; failure markers that are still in the output cap the grade.
describe("readTestRun", () => {
  test("a summary: the exact counts", () => {
    assert.deepEqual(readTestRun("ℹ pass 4\nℹ fail 2\n"), { passed: 4, failed: 2 });
  });
  test("no summary, failure markers left: not counted, failing", () => {
    // `npm test 2>&1 | tail -40` on Node's spec output keeps only the failure details.
    const cut = "✖ failing tests:\n\ntest at test/money.test.js:25:3\n✖ an uneven total keeps every cent (1.4ms)\n  AssertionError\n";
    assert.deepEqual(readTestRun(cut), { passed: null, failed: null, cut: true, failing: true });
    assert.equal(readTestRun("not ok 3 - the extra cents\n").failing, true);
    assert.equal(readTestRun("FAILED tests/test_money.py::test_split - AssertionError\n").failing, true);
    // go test -v lines are counts already (one line for each test), so a cut go run still counts what it shows.
    assert.deepEqual(readTestRun("--- FAIL: TestSplit (0.00s)\n"), { passed: 0, failed: 1 });
    assert.equal(readTestRun(" FAIL  src/money.test.ts > split\n").failing, true);
  });
  test("no summary and no failure marker: not counted, not known to fail", () => {
    assert.deepEqual(readTestRun("  at Test.run (node:internal/test_runner/test:1201:25)\n"), { passed: null, failed: null, cut: true, failing: false });
  });
  test("the header of Node's failing list alone is not a failure", () => {
    assert.equal(readTestRun("✖ failing tests:\n").failing, false);
  });
});

// Review 0.4.0, lane 2, F1: a summary with 0 failed tests won over the failure in the same output.
describe("a summary without a failed test, in a run that failed", () => {
  const runOf = (command, output, exit = null) => readTestRuns(command, output, [], "/", exit)[0];
  const isGreen = (run) => !run.failing && !(run.failed > 0) && (!run.cut || run.exit === "ok");
  const NODE_OK = "ℹ pass 3\nℹ fail 0\nℹ cancelled 0\n";

  const RED = {
    "pytest errors": ["pytest | tail -5", "ERROR tests/test_db.py::test_a - ConnectionError\n==== 3 passed, 2 errors in 0.50s ====\n", 2],
    "pytest with only errors": ["pytest | tail -5", "==== 1 error in 0.50s ====\n", 1],
    "a jest suite that does not load": ["npx jest | tail -20", "FAIL src/a.test.js\n  ● Test suite failed to run\n\nTest Suites: 1 failed, 1 passed, 2 total\nTests:       5 passed, 5 total\n", 1],
    "a vitest file that does not load": ["npx vitest run | tail", " Test Files  1 failed | 2 passed (3)\n      Tests  5 passed (5)\n", 1],
    "only vitest files that do not load": ["npx vitest run | tail", " Test Files  1 failed (1)\n      Tests  no tests\n", 1],
    "a vitest error outside a test": ["npx vitest run | tail", " Test Files  3 passed (3)\n      Tests  5 passed (5)\n     Errors  1 error\n", 1],
    "a cancelled node test": ["node --test | tail", "ℹ pass 1\nℹ fail 0\nℹ cancelled 1\n", 1],
    "a cancelled TAP test": ["node --test --test-reporter=tap | tail", "# pass 1\n# fail 0\n# cancelled 1\n", 1],
    "a bun file that does not load": ["bun test | tail", " 5 pass\n 0 fail\n 1 error\nRan 5 tests across 2 files. [2.10s]\n", 1],
    "a Go package that does not build": ["go test -v ./... | tail", "--- PASS: TestA (0.00s)\nok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n", 1],
    "a Go test binary that stops": ["go test -v . | tail", "--- PASS: TestA (0.00s)\nexit status 3\nFAIL\tx/a\t0.1s\nFAIL\n", 1],
  };
  for (const [name, [command, output, failed]] of Object.entries(RED))
    test(`${name}: red, also with exit 0`, () => {
      assert.equal(runOf(command, output).failed, failed);
      assert.equal(runOf(command, output, "ok").failed, failed);
    });

  test("the errors of one of two runs of a step do not stay after a green run", () => {
    const run = runOf("npx jest | tail; npx jest | tail", "Test Suites: 1 failed, 1 total\nTests:       5 passed, 5 total\nTest Suites: 1 passed, 1 total\nTests:       6 passed, 6 total\n");
    assert.deepEqual([run.passed, run.failed, isGreen(run)], [6, 0, true]);
  });

  const DOUBT = {
    "a pytest run that was interrupted": ["pytest | tail", "!!!!!! KeyboardInterrupt !!!!!!\n==== 3 passed in 0.1s ====\n"],
    "a failure line": ["node --test | tail", `not ok 2 - b\n${NODE_OK}`],
    "a coverage limit": ["npx jest | tail", `Jest: "global" coverage threshold for lines (80%) not met: 60%\nTest Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\n`],
    "an npm error": ["npm test | tail", `${NODE_OK}npm error code 1\n`],
    "a jest summary without its suites": ["npx jest | grep Tests:", "Tests:       5 passed, 5 total\n"],
    "a vitest summary without its files": ["npx vitest run | grep Tests", "      Tests  5 passed (5)\n"],
    "go test -v without the result of its package": ["go test -v ./... | head -2", "--- PASS: TestA (0.00s)\n"],
    "no test ran": ["node --test | tail", "ℹ pass 0\nℹ fail 0\n"],
  };
  for (const [name, [command, output]] of Object.entries(DOUBT))
    test(`${name}: not counted, so never green`, () => {
      const run = runOf(command, output);
      assert.deepEqual([run.cut, run.failing, isGreen(run)], [true, false, false]);
    });

  test("the exit code 0 of the runner itself is stronger than a line that looks like an error", () => {
    assert.equal(isGreen(runOf("node --test", `ERROR a log line of a test that passes\n${NODE_OK}`, "ok")), true);
  });

  test("a complete green summary through a pipe stays green", () => {
    assert.equal(isGreen(runOf("node --test | tail -8", NODE_OK)), true);
    assert.equal(isGreen(runOf("npx vitest run | tail", " Test Files  3 passed (3)\n      Tests  5 passed | 1 skipped (6)\n")), true);
    assert.equal(isGreen(runOf("npx jest | tail", "Test Suites: 1 skipped, 3 passed, 3 of 4 total\nTests:       5 passed, 5 total\n")), true);
    assert.equal(isGreen(runOf("go test -v ./... | tail", "--- PASS: TestA (0.00s)\nPASS\nok  \tx/a\t0.1s\n")), true);
    assert.equal(isGreen(runOf("pytest | tail", "==== 3 passed, 1 xfailed, 1 warning in 0.1s ====\n")), true);
  });

  const PARTS = {
    "node with the pass line only": ["node --test | tail", "ℹ pass 3\n"],
    "node with the fail line only": ["node --test | tail", "ℹ fail 0\n"],
    "TAP with the pass line only": ["node --test --test-reporter=tap | tail", "# pass 3\n"],
    "TAP with the fail line only": ["node --test --test-reporter=tap | tail", "# fail 0\n"],
    "bun with the pass line only": ["bun test | tail", " 3 pass\n"],
    "vitest with no Tests line": ["npx vitest run | tail", " Test Files  3 passed (3)\n"],
    "jest with no Tests line": ["npx jest | tail", "Test Suites: 3 passed, 3 total\n"],
  };
  for (const [name, [command, output]] of Object.entries(PARTS)) {
    test(`a part of a summary through a pipe is not green: ${name}`, () => {
      const run = runOf(command, output);
      assert.deepEqual([run.cut, run.failing, isGreen(run)], [true, false, false]);
    });
  }

  test("a part of a summary with its own exit code ok is green", () => {
    assert.equal(isGreen(runOf("node --test", "ℹ pass 3\n", "ok")), true);
    assert.equal(isGreen(runOf("npx vitest run", " Test Files  3 passed (3)\n", "ok")), true);
  });

  test("a red summary is red also with exit ok", () => {
    assert.equal(runOf("node --test", "ℹ pass 3\nℹ fail 1\n", "ok").failed, 1);
  });

  // The refuter's narrowing: these have no summary that a reader knows, so they were never green.
  test("pytest -q and go test without -v stay as they were", () => {
    assert.deepEqual(readTestRun("3 passed, 2 errors in 0.50s\n"), { passed: null, failed: null, cut: true, failing: false });
    assert.equal(isGreen(runOf("go test ./... | tail", "ok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n")), false);
  });
});

// Review 0.4.0, lane 2, F3 (D-20261201-4745): a run of a part, or of no test, cleared a red run.
describe("covers: what a green run clears", () => {
  const runOf = (command) => readTestRuns(command, "", [], "/", "ok")[0];
  const clears = (green, red) => covers(runOf(green), runOf(red));

  test("a flag that is not known clears only a run with the same text", () => {
    for (const [green, red] of [
      ["npx jest --testPathPattern=invoice", "npx jest"],
      ["cargo test --package=core", "cargo test"],
      ["npm test --workspace=packages/a", "npm test"],
      ["pytest --ignore=tests/broken", "pytest"],
      ["pytest --ignore tests/broken", "pytest tests"],
      ["pytest --lf", "pytest"],
      ["go test -short ./...", "go test ./..."],
      ["go test -count=0 ./...", "go test ./..."],
      ["npx vitest --changed", "npx vitest"],
    ]) {
      assert.equal(clears(green, red), false, green);
      assert.equal(clears(green, green), true, `${green} again`);
    }
  });

  test("a red run with a flag that is not known can have more tests than a run of everything", () => {
    assert.equal(clears("pytest", "pytest --runslow"), false);
    assert.equal(clears("cargo test", "cargo test --package=core"), false);
    assert.equal(clears("pytest --runslow", "pytest --runslow"), true);
  });

  test("a flag that changes only the output or the speed stays a run of everything", () => {
    for (const [green, red] of [
      ["pytest -q --tb=short -x", "pytest tests/a"],
      ["npx jest --ci --runInBand", "npx jest src/a"],
      ["go test -v -race -count=1 ./...", "go test ./a"],
      ["node --test --test-reporter=tap", "node --test a.test.mjs"],
      ["cargo test --workspace --quiet", "cargo test money"],
      ["npm test --silent --", "npm test money"],
      ["pytest", "pytest -k one --ignore tests/b"],
    ])
      assert.equal(clears(green, red), true, green);
  });

  test("another target or another folder of packages is another run", () => {
    assert.equal(clears("make test-lint", "make test"), false);
    assert.equal(clears("npm run test:unit", "npm test"), false);
    assert.equal(clears("go test", "go test ./..."), false);
    assert.equal(clears("go test ./...", "go test"), true);
    assert.equal(clears("jest -t 'b (y)'", "jest -t 'a (x)'"), false);
  });
});

describe("a command that runs no test", () => {
  const runsOf = (command, output, exit = "ok") => readTestRuns(command, output, [{ key: "gate:fast", command: "make fast" }], "/", exit);

  // Seen 2026-12-01: `cargo test --help` was recorded as a green run with 1 passed test.
  const HELP = "Execute all unit and integration tests\n\nℹ pass 1\nℹ fail 0\n# pass 1\n# fail 0\n 1 pass\n 0 fail\n";
  test("--help and --version record no run, also with text that looks like a summary, green or red", () => {
    for (const runner of ["cargo test", "pytest", "npx jest", "npx vitest", "go test", "npm test", "node --test", "make fast", "bun test"])
      for (const flag of ["--help", "-h", "--version", "-V"]) {
        assert.deepEqual(runsOf(`${runner} ${flag}`, HELP), [], `${runner} ${flag}`);
        assert.deepEqual(runsOf(`${runner} ${flag}`, HELP.replaceAll("fail 0", "fail 2"), "failed"), [], `${runner} ${flag}`);
      }
    assert.deepEqual(runsOf("cargo test -- --help 2>&1 | head", HELP), []);
  });

  test("the help of one step does not take the counts of the step after it", () => {
    const runs = runsOf("cargo test --help; node --test", "Execute all tests\nℹ pass 3\nℹ fail 0\n");
    assert.deepEqual(runs.map((r) => [r.name, r.passed]), [["node --test", 3]]);
  });

  test("a list of tests or a build without a run is no run; a failure of it is red", () => {
    for (const command of ["pytest --collect-only -q", "pytest --co", "npx jest --listTests", "npx vitest list", "cargo test --no-run", "cargo test -- --list", "go test -list . ./...", "go test -c", "make fast -n", "npx jest -v"]) {
      assert.deepEqual(runsOf(command, "12 tests collected in 0.01s\n"), [], command);
      assert.equal(runsOf(command, "boom\n", "failed")[0].failing, true, command);
    }
  });

  test("npm -v prints a version; the -v after `--` is a flag of the script", () => {
    assert.deepEqual(runsOf("npm test -v", "11.0.0\n"), []);
    assert.equal(runsOf("npm test -- -v", "ℹ pass 3\nℹ fail 0\n").length, 1);
  });

  test("the flags of a row belong to the row", () => {
    const rows = [{ key: "gate:fast", command: "./gate.sh -h db" }];
    const [wide, small] = ["./gate.sh -h db", "./gate.sh -h db src"].map((c) => readTestRuns(c, "", rows, "/", "ok")[0]);
    assert.equal(covers(wide, small), true);
  });

  test("a word in a name filter is no flag", () => {
    assert.equal(runsOf("npx jest -t 'prints --help'", "Tests:       3 passed, 3 total\n").length, 1);
    assert.equal(runsOf('npx mocha --grep="the --version flag"', "").length, 1);
  });
});

// Architecture report of round 2, section 2.3: the scope of a run, and the one reader of steps.
describe("the scope of a run", () => {
  const ROWS = [{ key: "gate:fast", command: "pytest" }];
  const runOf = (command, rows = [], output = "", exit = "ok") => readTestRuns(command, output, rows, "/work", exit)[0];
  const scopes = (rows, table) => {
    for (const [command, scope] of table) assert.equal(runOf(command, rows).scope, scope, command);
  };

  test("T7, T8, T11, T12: without a gate row", () => {
    scopes([], [
      ["pytest", "whole"], ["pytest -q --tb=short", "whole"], ["npx vitest run --coverage", "whole"], ["npm test", "whole"], ["npm test --silent --", "whole"], ["go test ./...", "whole"], ["claude plugin test .", "whole"], ["CI=1 npm test", "whole"],
      ["pytest -k one", "part"], ["pytest 'tests/a b.py'", "part"], ['pytest "$FILE"', "part"], ["npm test -- -t one", "part"], ["npm test -- src/a.test.ts", "part"], ["go test", "part"], ["npx vitest run src", "part"], ["npm run test:unit", "part"], ["make test-unit", "part"],
      ["pytest --lf", "unknown"], ["PYTEST_ADDOPTS=--co pytest", "unknown"], ['FOO="a b" pytest', "unknown"], ["FOO=$X pytest -k one", "unknown"],
    ]);
  });
  test("T8, T9, T18: with a gate row", () => {
    scopes(ROWS, [["pytest", "whole"], ["pytest -q", "whole"], ["uv run pytest", "whole"], ["pytest tests/a.py", "part"], ["pytest --lf", "unknown"], ["npm test", "part"]]);
    scopes([{ key: "gate:fast", command: "RUN_SLOW=1 CI=1 pytest" }], [["RUN_SLOW=1 pytest", "whole"], ["pytest", "part"], ["RUN_SLOW=2 pytest", "unknown"]]);
    const open = [{ key: "gate:scoped", command: "make scoped PATHS=", open: true }];
    scopes(open, [["make scoped PATHS=src/a", "part"], ["make scoped PATHS=", "part"]]);
    assert.deepEqual(runOf("make scoped PATHS='src/a b' x", open).args, ["src/a b", "x"]);
  });
  test("a word that the shell fills in matches only the row with the same text", () => {
    const rows = [{ key: "gate:fast", command: "go test $(go list ./...)" }];
    assert.equal(runOf("go test $(go list ./...)", rows).scope, "whole");
    assert.deepEqual(readTestRuns('node "$X" --cmd "node --test"', "", [{ key: "gate:fast", command: "node --test" }]).map((r) => r.name), []);
    const open = [{ key: "gate:scoped", command: "make scoped PATHS=", open: true }];
    assert.deepEqual([runOf('make scoped PATHS="$P"', open).name, runOf('make scoped PATHS="$P"', open).args], ["gate:scoped", [null]]);
    assert.deepEqual([runOf("go test $(cat x)", rows).name, runOf("go test $(cat x)", rows).scope], ["go test", "part"]);
  });
  test("two paths that the shell fills in are not the same path", () => {
    assert.equal(covers(runOf('pytest -q "$A"'), runOf('pytest "$A"')), false);
    assert.equal(covers(runOf('pytest "$A"'), runOf('pytest "$A"')), true, "the same text");
    assert.equal(covers(runOf("pytest"), runOf('pytest "$A"')), true, "the whole run");
  });

  test("T4: exitOnly is a failed exit with no summary and no failure line", () => {
    const failed = (output, exit = "failed") => runOf("pytest --timeout=60", [], output, exit).exitOnly;
    assert.equal(failed("error: unrecognized arguments\n"), true);
    assert.equal(failed("==== 2 failed in 0.1s ====\n"), undefined);
    assert.equal(failed("==== 2 passed in 0.1s ====\n"), undefined);
    assert.equal(failed("FAILED tests/a.py::t\n"), undefined);
    assert.equal(failed("", "ok"), undefined);
  });

  test("R2, R6: the steps and the folders come from the one step reader", () => {
    const runs = (command) => readTestRuns(command, "", [], "/work", "ok").map((r) => [r.name, r.dir]);
    assert.deepEqual(runs('FOO="a b" pytest'), [["pytest", "/work"]]);
    assert.deepEqual(runs("cd -- /tmp && npm test"), [["npm test", "/tmp"]]);
    assert.deepEqual(runs("pushd /tmp && npm test"), [["npm test", null]]);
    assert.deepEqual(runs("echo $((1<<k))\nnpm test"), [["npm test", "/work"]]);
    assert.deepEqual(runs("f() { cd /tmp; }; f; npm test"), [["npm test", null]]);
    assert.deepEqual(runs("git commit -m 'run; npm test'"), []);
  });
  test("the text of a command in quotes is no test run", () => {
    assert.deepEqual(readTestRuns('node -e "run(1); x --test"', ""), []);
    assert.deepEqual(readTestRuns('node "$KIT/verify-staged.mjs" "node --test"', ""), []);
  });
  test("the exit code belongs to the test only in a plain chain of &&", () => {
    const exit = (command) => runOf(command, [], "").exit ?? null;
    for (const command of ["pytest", "cd . && pytest", "pytest  -q", "pytest -k 'a; b|c'", 'pytest -k "a \\" ; b"', "pytest >log 2>&1", "time pytest"]) assert.equal(exit(command), "ok", command);
    for (const command of ["pytest | tail", "pytest; x", "pytest -k it\\'s; echo 'x'", "pytest || true", "pytest &", "(pytest)", "! pytest", "pytest $(x)"]) assert.equal(exit(command), null, command);
  });
});

describe("the row of a step", () => {
  const nameIn = (command, rows) => readTestRuns(command, "", rows, "/", "ok")[0]?.name;
  const orders = (rows) => [rows, [...rows].reverse()];

  test("the longest row that a step starts with is its row", () => {
    const rows = [...rowsOf("gate:fast", "npx vitest run"), ...rowsOf("gate:e2e", "npx vitest run --config e2e.config.ts")];
    for (const order of orders(rows)) {
      assert.equal(nameIn("npx vitest run --config e2e.config.ts", order), "gate:e2e");
      assert.equal(nameIn("npx vitest run --config e2e.config.ts src", order), "gate:e2e");
      assert.equal(nameIn("npx vitest run src", order), "gate:fast");
    }
  });

  test("a closed row wins over an open one", () => {
    const rows = [...rowsOf("gate:pkg", "make test-<pkg>"), ...rowsOf("gate:all", "make test-all")];
    for (const order of orders(rows)) {
      assert.equal(nameIn("make test-all", order), "gate:all");
      assert.equal(nameIn("make test-core", order), "gate:pkg");
    }
  });

  test("the first of two rows with the same words is the row", () => {
    const rows = [...rowsOf("gate:fast", "pytest"), ...rowsOf("gate:scoped", "pytest <paths>")];
    assert.equal(nameIn("pytest tests", rows), "gate:fast");
  });
});

describe("cargo and mocha failures are failures with a result", () => {
  const CARGO = "running 2 tests\ntest a ... ok\ntest b ... FAILED\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n";
  const MOCHA = "  3 passing (12ms)\n  1 failing\n\n  1) suite\n       test:\n     Error: x\n";
  const run = (command, output, exit) => readTestRuns(command, output, [], "/", exit)[0];

  test("a failed run is failing, not exitOnly, and has no counts", () => {
    for (const [command, output] of [["cargo test --all-features", CARGO], ["mocha --config slow.json", MOCHA]]) {
      const { failing, exitOnly, passed } = run(command, output, "failed");
      assert.deepEqual([failing, exitOnly, passed], [true, undefined, null], command);
    }
  });

  test("a run that prints `0 failing` is no failure", () => {
    for (const [command, output] of [["npm test", "  3 passing (10ms)\n  0 failing\n"], ["npx mocha", "  0 failing\n"], ["npm test", "00 failing\n"]]) {
      const { failing, failed } = run(command, output, "ok");
      assert.deepEqual([failing, failed], [false, null], JSON.stringify(output));
    }
    for (const n of [1, 10, 205]) assert.equal(run("npx mocha", `  ${n} failing\n`, "failed").exitOnly, undefined, String(n));
  });

  test("a filtered summary of a passing run stays cut", () => {
    const CARGO_OK = "test result: ok. 4 passed; 0 failed; 0 ignored\n";
    const MOCHA_OK = "  3 passing (10ms)\n";
    for (const [command, output] of [["npx mocha | grep passing", MOCHA_OK], ["npx mocha | head -5", `  \u2714 a\n${MOCHA_OK}`], ["cargo test | grep 'test result: ok'", CARGO_OK], ["cargo test | head -5", CARGO_OK]]) {
      const { passed, failed, cut } = run(command, output, "ok");
      assert.deepEqual([passed, failed, cut], [null, null, true], command);
    }
  });
});

describe("colour codes and prefixes in the output", () => {
  const ESC = "\u001b";
  const run = (command, output, exit = "failed") => readTestRuns(command, output, [], "/", exit)[0];

  test("colour codes are no text of the output", () => {
    for (const sgr of ["31", "0", "1;31", "38;5;196", "38;2;1;2;3"]) {
      const { failing, exitOnly } = run("npx mocha", `${ESC}[${sgr}m  2 failing ${ESC}[0m\n`);
      assert.deepEqual([failing, exitOnly], [true, undefined], sgr);
    }
    const vitest = run("npx vitest run", `${ESC}[2K${ESC}[1G Test Files  1 failed | 2 passed (3)\n${ESC}[2K${ESC}[1G      Tests  2 failed | 5 passed (7)\n`);
    assert.deepEqual([vitest.passed, vitest.failed, vitest.exitOnly], [5, 2, undefined]);
    const jest = run("npx jest", `${ESC}[2K${ESC}[1GTest Suites: 1 failed, 2 passed, 3 total\n${ESC}[2K${ESC}[1GTests:       2 failed, 5 passed, 7 total\n`);
    assert.deepEqual([jest.passed, jest.failed, jest.exitOnly], [5, 2, undefined]);
  });

  test("a prefix hides the result: the run is red by its exit code", () => {
    const { failing, exitOnly } = run("npx mocha", "web:test:   2 failing\n");
    assert.deepEqual([failing, exitOnly], [true, true]);
  });
});

describe("readTestSteps: context", () => {
  const GO_ROWS = rowsOf("gate:fast", "go vet ./... && go test ./...");
  const LINT = [{ command: "go vet ./...", dir: "/repo" }];

  test("context makes a lone step whole", () => {
    const [alone] = readTestSteps("go test ./...", "ok\tpkg\t0.1s\n", GO_ROWS, "/repo", "ok");
    assert.equal(alone.scope, "part");
    const runs = readTestSteps("go test ./...", "ok\tpkg\t0.1s\n", GO_ROWS, "/repo", "ok", LINT);
    assert.equal(runs.length, 1);
    assert.deepEqual([runs[0].name, runs[0].scope, runs[0].passed, runs[0].exit], ["gate:fast", "whole", null, "ok"]);
  });

  test("a lone step with context has the same result as the row in one command", () => {
    const row = "node -e 'process.exit(0)' && node --test a.test.mjs";
    const rows = rowsOf("gate:fast", row);
    const out = "ℹ pass 3\nℹ fail 0\n";
    const whole = readTestSteps(row, out, rows, "/repo", "ok").find((r) => r.passed === 3);
    const [lone] = readTestSteps("node --test a.test.mjs", out, rows, "/repo", "ok", [{ command: "node -e 'process.exit(0)'", dir: "/repo" }]);
    assert.deepEqual([lone.name, lone.scope, lone.of, lone.passed, lone.exit], [whole.name, whole.scope, whole.of, whole.passed, whole.exit]);
  });

  test("a context step makes no run and takes no exit code", () => {
    const runs = readTestSteps("go test ./...", "FAIL\tpkg\t0.1s\n--- FAIL: TestA (0.00s)\n", GO_ROWS, "/repo", "failed", LINT);
    assert.deepEqual(runs.map((r) => [r.base, r.failed > 0, r.exit]), [["go test ./...", true, "failed"]]);
  });

  test("every existing case, called with context []", () => {
    const cases = [
      ["npm test", "ℹ pass 5\nℹ fail 0\n", []],
      ["go test ./...", "ok\tpkg\t0.1s\n", GO_ROWS],
      ["go vet ./... && go test ./...", "ok\tpkg\t0.1s\n", GO_ROWS],
      ["pytest -q | tail -3", "==== 2 failed, 8 passed in 1.0s ====\n", rowsOf("gate:fast", "pytest")],
    ];
    for (const [command, output, rows] of cases) {
      for (const exit of [null, "ok", "failed"]) assert.deepEqual(readTestSteps(command, output, rows, "/repo", exit, []), readTestSteps(command, output, rows, "/repo", exit), `${command} ${exit}`);
    }
  });
});
