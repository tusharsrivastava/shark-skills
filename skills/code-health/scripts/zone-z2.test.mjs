import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { stateOf } from "./test-record.mjs";
import { readTestRuns, rowsOf } from "./test-runs.mjs";

const ROOT = "/repo";
const GATE_ROWS = [...rowsOf("gate:fast", "node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs"), ...rowsOf("gate:fast", "claude plugin test mods/shark-overdrive")];
const NODE_GREEN = "ℹ tests 1228\nℹ suites 10\nℹ pass 1228\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 316703\n";
const NODE_RED = "✖ a fails\nℹ tests 1228\nℹ suites 10\nℹ pass 1226\nℹ fail 2\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 316703\n";
const NODE_EMPTY = "ℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 12\n";
const BUN_GREEN = " 250 pass\n 0 fail\nRan 250 tests across 20 files. [3.00s]\n";

const withGate = (command, output, exit = "ok") => stateOf(readTestRuns(command, output, GATE_ROWS, ROOT, exit), ["gate:fast"]);
const withoutGate = (command, output, exit = "ok") => stateOf(readTestRuns(command, output, [], ROOT, exit), []);
const GREEN_WHOLE = { state: "green", coverage: "whole" };
const GREEN_PARTIAL = { state: "green", coverage: "partial" };

describe("zone Z2: each form of a test command has a defined state (D-INPUT)", () => {
  test("a node --test step with the gate paths in another order, through a pipe that keeps the summary, is one step of the gate row", () => {
    assert.deepEqual(withGate("node --test 'skills/*/scripts/*.test.mjs' hooks/*.test.mjs 2>&1 | tail -8", NODE_GREEN), GREEN_PARTIAL);
  });
  test("a node --test step with the gate paths in another order and its output in a file is one step of the gate row", () => {
    assert.deepEqual(withGate("node --test 'skills/*/scripts/*.test.mjs' hooks/*.test.mjs > /tmp/out 2>&1", ""), GREEN_PARTIAL);
  });
  test("a staged node --test step with the gate paths in another order is one step of the gate row", () => {
    assert.deepEqual(withGate("node --test skills/*/scripts/*.test.mjs hooks/*.test.mjs && node evals/attest.mjs verify", NODE_GREEN), GREEN_PARTIAL);
  });
  test("a green run of one test file in a project with a gate row is stale with the reason that it is not the gate", () => {
    assert.deepEqual(withGate("node --test hooks/a.test.mjs", NODE_GREEN), { state: "stale", coverage: null, notGate: true });
  });
  test("the mod tests run from their own folder are the claude plugin test step of the gate row", () => {
    const [run] = readTestRuns("cd mods/shark-overdrive && claude plugin test .", BUN_GREEN, GATE_ROWS, ROOT, "ok");
    assert.equal(run.name, "gate:fast");
  });
  test("a node --test step with the gate paths in the row order, through a pipe that keeps the summary, is one step of the gate row", () => {
    assert.deepEqual(withGate("node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs 2>&1 | tail -8", NODE_GREEN), GREEN_PARTIAL);
  });
  test("a node --test step with the gate paths in the row order and its output in a file is one step of the gate row", () => {
    assert.deepEqual(withGate("node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs > /tmp/out 2>&1", ""), GREEN_PARTIAL);
  });
  test("in a project with no gate row, a bare runner is green and whole", () => {
    assert.deepEqual(withoutGate("node --test", NODE_GREEN), GREEN_WHOLE);
  });
  test("in a project with no gate row, a run of one test file is green and partial", () => {
    assert.deepEqual(withoutGate("node --test hooks/a.test.mjs", NODE_GREEN), GREEN_PARTIAL);
  });
  test("in a project with no gate row, a run with test paths through a pipe is green and partial", () => {
    assert.deepEqual(withoutGate("node --test 'skills/*/scripts/*.test.mjs' hooks/*.test.mjs 2>&1 | tail -8", NODE_GREEN), GREEN_PARTIAL);
  });
});

describe("zone Z2: a partial run is never green and whole, and a red run is never hidden (D-GUARD)", () => {
  test("a run of only the mod tests is not the whole gate:fast row", () => {
    assert.deepEqual(withGate("claude plugin test mods/shark-overdrive", BUN_GREEN), GREEN_PARTIAL);
  });
  test("in a project with no gate row, the mod tests in a subfolder are not the whole suite", () => {
    assert.deepEqual(withoutGate("cd mods/shark-overdrive && claude plugin test .", BUN_GREEN), GREEN_PARTIAL);
  });
  test("both steps of the gate:fast row make the code green and whole", () => {
    assert.deepEqual(withGate("node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs && claude plugin test mods/shark-overdrive", NODE_GREEN + BUN_GREEN), GREEN_WHOLE);
  });
  test("a green run of each step of the gate:fast row on the same code makes the code green and whole", () => {
    const runs = [
      ...readTestRuns("node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs", NODE_GREEN, GATE_ROWS, ROOT, "ok"),
      ...readTestRuns("claude plugin test mods/shark-overdrive", BUN_GREEN, GATE_ROWS, ROOT, "ok"),
    ];
    assert.deepEqual(stateOf(runs, ["gate:fast"]), GREEN_WHOLE);
  });
  test("a red full-suite run with the gate paths in another order is red", () => {
    assert.equal(withGate("node --test 'skills/*/scripts/*.test.mjs' hooks/*.test.mjs 2>&1 | tail -8", NODE_RED).state, "red");
  });
  test("a gate row run that ran no test is not green", () => {
    assert.deepEqual(withGate("node --test hooks/*.test.mjs skills/*/scripts/*.test.mjs", NODE_EMPTY), { state: "stale", coverage: null, ranNoTest: true });
  });
});
