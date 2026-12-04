import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { benchCases, recordOf } from "./record.mjs";

const dir = mkdtempSync(join(tmpdir(), "bench-record-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const result = (name, passed) => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "result.json"), JSON.stringify({ passed }));
};

test("a run passes only with a passing result for every case", () => {
  result("a", true);
  assert.deepEqual(recordOf(dir, ["a", "b"]), { passed: false, cases: [{ case: "a", passed: true }], missing: ["b"] });
  result("b", false);
  assert.equal(recordOf(dir, ["a", "b"]).passed, false);
  result("b", true);
  assert.equal(recordOf(dir, ["a", "b"]).passed, true);
});

test("the cases of the bench are the folders with a prompt", () => {
  assert.ok(benchCases().includes("go-gin-p1"));
  assert.ok(!benchCases().includes("docker") && !benchCases().includes("_lib"));
});
