import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PY, PY_RED, VITEST, NODE, project, gate, state, both, ok, fail, recordFile } from "./health-coverage.fixture.mjs";
import { SCRIPT, dirs, git, ARCH_OK, repo, write, SAFE } from "./health.fixture.mjs";
import { dismissedRuns, lastTestRun, loadProject, main, recordStagedRun, recordTestRun, redRuns, stagedFingerprint, stagedTestState } from "./health.mjs";

// Architecture report of round 2, sections 2.3 and 9: the rows T1 to T26 and G1a to G1c.
describe("what a test run covers", () => {
  describe("a whole row clears no other row, folder, environment or narrowed run", () => {
    const stays = (red, redOutput, green, row = "pytest") => {
      const dir = gate(row);
      write(dir, { "sub/.keep": "", "pkg/.keep": "" });
      fail(dir, red, redOutput);
      ok(dir, green);
      assert.equal(state(dir), "red", red);
    };

    test("a failure with no result in another folder or of another runner stays red", () => {
      stays("cd sub && pytest --bogus", "error: bad\n", "pytest");
      stays("npm test", "error: bad\n", "pytest");
    });

    test("a failure with a result and an environment or a flag that is not known stays red", () => {
      stays("DB=x pytest tests/a.py", PY_RED, "pytest");
      stays("pytest --bogus", PY_RED, "pytest");
    });

    test("a green run of some of the tests clears no failure of all of them", () => {
      stays("pytest", PY_RED, "pytest tests/a.py");
    });

    test("a failure with no result that is no run of the row stays red, also with the words of the row", () => {
      for (const red of ["DB=x pytest -q tests --bogus", "pytest -m e2e tests"]) stays(red, "error: bad\n", "pytest tests", "pytest tests");
    });

    const F1 = [
      [["cargo test --lib", "cargo test"], "cargo test", "test result: FAILED. 0 passed; 1 failed; 0 ignored\n", "cargo test --lib", "test result: ok. 2 passed; 0 failed; 0 ignored\n"],
      [["npx mocha test/unit", "npx mocha test/integration"], "npx mocha test/integration", "  3 passing (12ms)\n  1 failing\n", "npx mocha test/unit", "  4 passing (3ms)\n"],
      [["pytest -q tests/unit", "pytest -q tests/integration"], "pytest -q tests/integration", "boom\n", "pytest -q tests/unit", PY],
      [["npx vitest run", "npx vitest run --config e2e.config.ts"], "npx vitest run --config e2e.config.ts", "boom\n", "npx vitest run", VITEST],
      [["npm test --workspace=a", "npm test --workspace=b"], "npm test --workspace=b", "boom\n", "npm test --workspace=a", NODE],
      [["npx mocha test/unit"], "npx mocha test/integration/pay.js", "  1 failing\n", "npx mocha test/unit", "  4 passing (3ms)\n"],
    ];
    for (const [rows, red, redOutput, green, greenOutput] of F1)
      for (const order of rows.length > 1 ? [rows, [...rows].reverse()] : [rows])
        test(`${red} stays red after ${green} (rows ${order.join(", ")})`, () => {
          const dir = project(...order.map((command, i) => [`gate:${i}`, command]));
          fail(dir, red, redOutput);
          assert.equal(state(dir), "red");
          ok(dir, green, greenOutput);
          assert.equal(state(dir), "red");
        });

    test("a run in another folder is no run of the row", () => {
      for (const [row, command] of [["npm test", "npm --prefix pkg test"], ["make test", "make -C sub test"]]) {
        const dir = gate(row);
        ok(dir, command);
        assert.equal(state(dir), "stale", command);
      }
    });
  });

  describe("the staged record folds its runs as the working record does", () => {
    const NODE_RED = "ℹ pass 1\nℹ fail 1\n";
    const staged = () => {
      const dir = gate("node --test");
      write(dir, { "a.py": SAFE + "# staged\n" });
      git(dir, "add", "-A");
      write(dir, { "a.py": SAFE + "# working folder\n" });
      const here = loadProject(dir);
      const verify = (command, output, exit, folder = dir) => recordStagedRun(here, { code: stagedFingerprint(here), command, output, exit, dir: folder });
      return { here, verify, dir };
    };

    test("a narrower green staged run does not hide a red one", () => {
      const { here, verify } = staged();
      assert.equal(verify("node --test", NODE_RED, 1), "red");
      assert.equal(verify("node --test b.test.mjs", NODE, 0), "red");
      assert.deepEqual(stagedTestState(here), { state: "red", isPart: true, coverage: null });
    });

    test("the same staged run clears itself in a new worktree", () => {
      const { here, verify } = staged();
      verify("node --test", NODE_RED, 1);
      verify("node --test b.test.mjs", NODE, 0);
      const other = mkdtempSync(join(tmpdir(), "health-test-"));
      dirs.push(other);
      assert.equal(verify("node --test", NODE, 0, other), "green");
      assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "whole" });
    });

    test("a failed command on the staged part is red until its tests pass alone", () => {
      const { here, verify } = staged();
      assert.equal(verify("node --test && ruff check", NODE, 1), "red");
      assert.equal(stagedTestState(here).state, "red");
      assert.equal(verify("node --test", NODE, 0), "green");
      assert.equal(stagedTestState(here).state, "green");
    });

    test("a failed command on the staged part with no result is cleared by the whole row, one with counts is not", () => {
      for (const [output, state] of [["boom\n", "green"], [NODE, "red"]]) {
        const { verify } = staged();
        assert.equal(verify("node --test --bogus && ruff check", output, 1), "red");
        assert.equal(verify("node --test", NODE, 0), state, output);
      }
    });

    test("a failed command with a red run leaves its green run green", () => {
      const { verify } = staged();
      assert.equal(verify("node --test && pytest", NODE + PY_RED, 1), "red");
      assert.equal(verify("pytest", PY, 0), "green");
    });

    test("the record keeps 20 staged parts", () => {
      const { here, dir } = staged();
      for (let i = 1; i <= 22; i++) recordStagedRun(here, { code: `part-${i}`, command: "node --test", output: NODE, exit: 0, dir });
      const kept = Object.keys(JSON.parse(readFileSync(join(dir, ".git/shark-health/staged-tests.json"), "utf8")));
      assert.deepEqual([kept.length, kept[0], kept.at(-1)], [20, "part-3", "part-22"]);
    });
  });

  describe("the grade", () => {
    const graded = (command) => {
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      ok(dir, command);
      const { grade, text } = main(["grade", "--force"], dir);
      return { grade, text, run: lastTestRun(loadProject(dir)), cached: main(["grade", "--cached"], dir).text };
    };
    test("G1a: the grade says that a green run is partial", () => {
      const { grade, run } = graded("pytest -k one");
      assert.deepEqual(grade.tests, { ...run, state: "green", coverage: "partial", verdict: "partial" });
    });
    test("G1d: the grade gives the verdict of the shown run: green, red", () => {
      assert.equal(graded("pytest").grade.tests.verdict, "green");
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      recordTestRun(dir, "pytest", "==== 2 failed, 8 passed in 1.0s ====");
      assert.equal(main(["grade", "--force"], dir).grade.tests.verdict, "red");
    });
    test("G1b: the grade text names a partial run", () => {
      const { text, cached, grade } = graded("pytest -k one");
      assert.match(text, /; tests green \(partial run\)\.$/);
      assert.match(cached, /; tests green \(partial run\)/);
      assert.deepEqual([grade.overall.grade, grade.overall.cappedBy], ["A+", undefined]);
    });
    test("G1c: a whole run changes no grade text", () => {
      const { text, grade } = graded("pytest");
      assert.equal(grade.tests.coverage, "whole");
      const dims = grade.dimensions.map((d) => `${d.name} ${d.grade ?? "-"}`).join(", ");
      const notVerified = grade.notVerified?.length ? `; not verified: ${grade.notVerified.join("; ")}` : "";
      assert.equal(text, `code-health: grade ${grade.overall.grade} (${dims})${notVerified}.`);
    });
  });

  // D-20261201-5f8a: a red run with no test result can be dismissed with a reason; a counted failure never.
  describe("tests dismiss", () => {
    const GO = "ok  \tx\t0.1s\n";
    const TYPO = "go test -timout 5m ./...";
    const USAGE_ERROR = "flag provided but not defined: -timout\n";
    const keyId = (key) => createHash("sha256").update(key).digest("hex").slice(0, 12);
    const workingRuns = (dir) => JSON.parse(readFileSync(recordFile(dir), "utf8")).runs;
    const stagedFile = (dir) => join(dir, ".git/shark-health/staged-tests.json");
    const stagedEntryOf = (dir) => Object.values(JSON.parse(readFileSync(stagedFile(dir), "utf8")))[0];
    const idOf = (runs, command) => keyId(Object.keys(runs).find((key) => key.endsWith(`|${command}`)));
    const workingId = (dir, command) => idOf(workingRuns(dir), command);
    const dismiss = (dir, id, reason = "typing error") => main(["tests", "dismiss", id, "--reason", reason], dir);
    const typo = (dir) => (fail(dir, TYPO, USAGE_ERROR), workingId(dir, TYPO));
    const stagedPart = () => {
      const dir = gate("go test ./...");
      write(dir, { "a.py": SAFE + "# staged\n" });
      git(dir, "add", "-A");
      write(dir, { "a.py": SAFE + "# working folder\n" });
      const here = loadProject(dir);
      const verify = (command, output, exit) => recordStagedRun(here, { code: stagedFingerprint(here), command, output, exit, dir });
      return { dir, here, verify };
    };

    test("dismiss: a red run with no test result stops being red, with its reason", () => {
      const dir = gate("go test ./...");
      ok(dir, "go test ./...", GO);
      const id = typo(dir);
      assert.equal(state(dir), "red");
      const r = dismiss(dir, id, "  typing error ");
      assert.deepEqual([r.code, r.dismissed.id, r.dismissed.command, r.dismissed.record, r.dismissed.reason], [0, id, TYPO, "working", "typing error"]);
      assert.equal(r.dismissed.dir, workingRuns(dir)[Object.keys(workingRuns(dir)).at(-1)].dir);
      assert.deepEqual(both(dir), ["green", "whole"]);
      const { dismissed } = Object.values(workingRuns(dir)).at(-1);
      assert.deepEqual([dismissed.reason, dismissed.at], ["typing error", r.dismissed.at]);
      const out = spawnSync("node", [SCRIPT, "tests", "dismiss", id, "--reason", "again", "--json"], { cwd: dir, encoding: "utf8" });
      assert.deepEqual([out.status, JSON.parse(out.stdout).dismissed.reason], [0, "again"]);
    });

    test("a dismissed run alone leaves the code stale", () => {
      const dir = gate("go test ./...");
      assert.equal(dismiss(dir, typo(dir)).code, 0);
      assert.deepEqual(both(dir), ["stale", null]);
      assert.equal(lastTestRun(loadProject(dir)).failing, false);
    });

    test("a doubt is red with its command, the grade shows it, and a dismissal ends it with its reason", () => {
      const dir = gate("go test ./...");
      ok(dir, "go test ./...", GO);
      fail(dir, 'cd "$W" && go test ./...', "FAIL\tx\t0.1s\n");
      assert.deepEqual(redRuns(loadProject(dir), "working").map(({ command, canDismiss, doubt }) => [command, canDismiss, doubt]), [["go test ./...", true, true]]);
      assert.deepEqual([both(dir), lastTestRun(loadProject(dir)).failing], [["red", null], true]);
      const id = keyId("doubt|go test ./...");
      assert.equal(dismiss(dir, id, "ran in the other repository").code, 0);
      assert.deepEqual(dismissedRuns(loadProject(dir)).map(({ command, reason }) => [command, reason]), [["go test ./...", "ran in the other repository"]]);
      assert.equal(state(dir), "green");
    });

    test("a doubt is not written for a failure in a known folder, and a whole run in the known folder ends it", () => {
      const dir = gate("go test ./...");
      fail(dir, 'cd "$W" && go test ./...', "FAIL\tx\t0.1s\n");
      ok(dir, "go test ./...", GO);
      assert.deepEqual([Object.values(workingRuns(dir)).some((run) => run.doubt), state(dir)], [false, "green"]);
    });

    // Review of 4cc9ad9, F1: the summary of another runner in the output hid the failure mark.
    test("dismiss refuses a run whose output shows a failure of any runner", () => {
      const GO_RED = "--- FAIL: TestTotal (0.00s)\n";
      for (const output of [`F.\n${GO_RED}FAILED tests/test_a.py::test_total\n1 failed, 1 passed in 0.02s\n`, `${GO_RED}boom\n`, "ℹ pass 1\nℹ fail 1\n"]) {
        const dir = gate("pytest");
        recordTestRun(dir, "pytest -q tests/test_b.py", PY, { exit: "ok" });
        recordTestRun(dir, "pytest -q", output, { exit: "failed" });
        const red = Object.entries(workingRuns(dir)).find(([, run]) => run.failing === true || run.failed > 0);
        assert.equal(dismiss(dir, keyId(red[0])).code, 1, output);
        assert.equal(state(dir), "red", output);
      }
    });

    test("dismiss refuses a run with a test result", () => {
      for (const [command, output, exit] of [
        ["pytest", PY_RED, "failed"],
        ["npx mocha", "  2 failing\n", "failed"],
        ["npx mocha | tail", "  2 failing\n", "ok"],
        ["pytest", PY, "failed"],
        ["pytest", PY, "ok"],
        ["pytest", "", null],
      ]) {
        const dir = gate("pytest");
        recordTestRun(dir, command, output, { exit });
        const before = readFileSync(recordFile(dir), "utf8");
        const r = dismiss(dir, keyId(Object.keys(workingRuns(dir))[0]));
        assert.deepEqual([r.code, /this run has a test result/.test(r.text)], [1, true], `${command} ${output}`);
        assert.equal(readFileSync(recordFile(dir), "utf8"), before);
      }
    });

    test("dismiss refuses a counted failure whose output was hidden the next time", () => {
      for (const hidden of ["node --test > out.txt 2>&1", "node --test"]) {
        const dir = gate("node --test");
        fail(dir, "node --test", "ℹ pass 1\nℹ fail 1\n");
        for (let i = 0; i < 2; i++) fail(dir, hidden, "boom\n");
        assert.equal(dismiss(dir, workingId(dir, "node --test")).code, 1, hidden);
        assert.equal(state(dir), "red");
      }
      const { verify, dir, here } = stagedPart();
      verify("node --test", "ℹ pass 1\nℹ fail 1\n", 1);
      verify("node --test > out.txt", "boom\n", 1);
      assert.equal(dismiss(dir, idOf(stagedEntryOf(dir).runs, "node --test")).code, 1);
      assert.equal(stagedTestState(here).state, "red");
    });

    test("a dismissal in a record does not hide a counted failure", () => {
      const dir = gate("pytest");
      fail(dir, "pytest");
      const doc = JSON.parse(readFileSync(recordFile(dir), "utf8"));
      for (const run of Object.values(doc.runs)) Object.assign(run, { dismissed: { reason: "x", at: "y" } });
      writeFileSync(recordFile(dir), JSON.stringify(doc));
      assert.equal(state(dir), "red");
      assert.equal(main(["grade"], dir).grade.tests.dismissed, undefined);
    });

    test("dismiss: usage and a run that is not there", () => {
      const dir = gate("go test ./...");
      const id = typo(dir);
      const code = (...args) => main(["tests", "dismiss", ...args], dir).code;
      assert.equal(code(), 2);
      assert.equal(code("--reason", "x"), 2);
      for (const bad of ["abc", `${id}0`, id.toUpperCase().replace(/^./, "G")]) assert.equal(code(bad, "--reason", "x"), 2, bad);
      assert.equal(code(id), 2);
      for (const bad of ["", "  ", "two\nlines", "a b", "bell\u0007", "\u001b[31mred", "x".repeat(201)]) assert.equal(code(id, "--reason", bad), 2, JSON.stringify(bad));
      assert.equal(code("0123456789ab", "--reason", "x"), 3);
      assert.equal(state(dir), "red");
      assert.equal(code(id, "--reason", "x".repeat(200)), 0);
      assert.equal(main(["tests", "dismiss", id, "--reason", "x"], gate("pytest")).code, 3, "no record");
    });

    test("a dismissal ends at the next source edit", () => {
      const dir = gate("go test ./...");
      const id = typo(dir);
      dismiss(dir, id);
      write(dir, { "a.py": SAFE + "# edit\n" });
      assert.equal(dismiss(dir, id).code, 3);
      assert.equal(main(["grade"], dir).grade.tests.dismissed, undefined);
      fail(dir, TYPO, USAGE_ERROR);
      assert.equal(state(dir), "red");
    });

    test("a dismissed run that fails again is red again", () => {
      for (const [output, canDismiss] of [[USAGE_ERROR, 0], ["--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n", 1]]) {
        const dir = gate("go test ./...");
        ok(dir, "go test ./...", GO);
        const id = typo(dir);
        dismiss(dir, id);
        assert.equal(state(dir), "green");
        fail(dir, TYPO, output);
        assert.equal(state(dir), "red", output);
        assert.equal(dismiss(dir, id).code, canDismiss, output);
      }
    });

    test("a red run of another step stays red after a dismissal", () => {
      const dir = gate("go test ./...");
      fail(dir, "go test ./a", "--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n");
      dismiss(dir, typo(dir));
      assert.equal(state(dir), "red");
      assert.equal(main(["grade", "--force"], dir).grade.tests.failing ?? main(["grade"], dir).grade.tests.failed > 0, true);
    });

    test("dismiss works on the run of a staged part", () => {
      const alone = stagedPart();
      assert.equal(alone.verify(TYPO, USAGE_ERROR, 2), "red");
      const r = dismiss(alone.dir, idOf(stagedEntryOf(alone.dir).runs, TYPO));
      assert.deepEqual([r.code, r.dismissed.record, stagedEntryOf(alone.dir).state], [0, "staged", "partial"]);
      assert.equal(stagedTestState(alone.here).state, "stale");

      const passed = stagedPart();
      passed.verify("go test ./...", GO, 0);
      passed.verify(TYPO, USAGE_ERROR, 2);
      dismiss(passed.dir, idOf(stagedEntryOf(passed.dir).runs, TYPO));
      assert.deepEqual([stagedEntryOf(passed.dir).state, stagedEntryOf(passed.dir).coverage], ["green", "whole"]);
      assert.equal(stagedTestState(passed.here).state, "green");
      assert.equal(passed.verify(TYPO, USAGE_ERROR, 2), "red", "the same step again");

      const counted = stagedPart();
      counted.verify("go test ./a", "--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n", 1);
      counted.verify(TYPO, USAGE_ERROR, 2);
      dismiss(counted.dir, idOf(stagedEntryOf(counted.dir).runs, TYPO));
      assert.equal(stagedEntryOf(counted.dir).state, "red");
      assert.equal(dismiss(counted.dir, idOf(stagedEntryOf(counted.dir).runs, "go test ./a")).code, 1);
    });

    test("one run with one id in both records: each dismiss takes one of them", () => {
      const { dir, here } = stagedPart();
      const id = typo(dir);
      const worktree = mkdtempSync(join(tmpdir(), "health-test-"));
      dirs.push(worktree);
      recordStagedRun(here, { code: stagedFingerprint(here), command: `cd ${dir} && ${TYPO}`, output: USAGE_ERROR, exit: 2, dir: worktree });
      assert.equal(idOf(stagedEntryOf(dir).runs, TYPO), id);
      assert.deepEqual([dismiss(dir, id).dismissed.record, stagedEntryOf(dir).state], ["working", "red"]);
      assert.deepEqual([dismiss(dir, id).dismissed.record, stagedEntryOf(dir).state], ["staged", "partial"]);
    });

    test("the grade shows a dismissed run and is not capped by it", () => {
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      const id = typo(dir);
      assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "C");
      const { at } = dismiss(dir, id).dismissed;
      const { grade, text } = main(["grade"], dir);
      assert.deepEqual(grade.tests.dismissed, [{ id, command: TYPO, reason: "typing error", at }]);
      assert.deepEqual([grade.overall.grade, grade.overall.cappedBy], ["A+", undefined]);
      assert.match(text, /; 1 failed run with no test result dismissed: `go test -timout 5m \.\/\.\.\.` \(typing error\)\.$/);
      assert.match(main(["grade", "--cached"], dir).text, /1 failed run with no test result dismissed/);
      fail(dir, "pytest");
      const capped = main(["grade"], dir).grade;
      assert.deepEqual([capped.overall.grade, capped.overall.cappedBy, capped.tests.dismissed.length], ["C", ["2 failing tests"], 1]);
    });

    test("the grade shows a dismissed run of the staged part, also when nothing ran in the working folder", () => {
      const { dir, verify } = stagedPart();
      verify(TYPO, USAGE_ERROR, 2);
      dismiss(dir, idOf(stagedEntryOf(dir).runs, TYPO));
      const { tests } = main(["grade"], dir).grade;
      assert.deepEqual([tests.dismissed.map((run) => run.command), tests.failing, tests.state], [[TYPO], false, "stale"]);
    });
  });
});
