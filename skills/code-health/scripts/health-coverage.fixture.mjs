// The helpers of the tests on what a test run covers.
import { join } from "node:path";
import { SAFE, repo } from "./health.fixture.mjs";
import { loadProject, recordTestRun, testCoverage, testState } from "./health.mjs";

export const PY = "==== 3 passed in 0.10s ====\n";
export const PY_RED = "==== 2 failed, 1 passed in 0.10s ====\n";
export const VITEST = " Test Files  1 passed (1)\n      Tests  3 passed (3)\n";
export const NODE = "ℹ pass 3\nℹ fail 0\n";
export const project = (...rowList) => {
  const table = rowList.map(([key, command]) => `| \`${key}\` | \`${command}\` | |\n`).join("");
  return repo({ "a.py": SAFE, "AGENTS.md": `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n${table}` });
};
export const gate = (command) => project(["gate:fast", command]);
export const state = (dir) => testState(loadProject(dir));
export const coverage = (dir) => testCoverage(loadProject(dir));
export const both = (dir) => [state(dir), coverage(dir)];
export const ok = (dir, command, output = PY) => recordTestRun(dir, command, output, { exit: "ok" });
export const fail = (dir, command, output = PY_RED) => recordTestRun(dir, command, output, { exit: "failed" });
export const recordFile = (dir) => join(dir, ".git/shark-health/tests.json");
