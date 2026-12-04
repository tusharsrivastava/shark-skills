import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { endOf, split, WAIT_MS } from "./background-runs.mjs";

const dir = mkdtempSync(join(tmpdir(), "bg-split-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("endOf: the output and the exit of an ended run; null while it runs", () => {
  assert.deepEqual(endOf("ℹ pass 1\n\n[exited with code 0]\n"), { output: "ℹ pass 1\n", exit: "ok" });
  assert.deepEqual(endOf("ℹ fail 1\n[exited with code 1]"), { output: "ℹ fail 1", exit: "failed" });
  assert.equal(endOf("ℹ pass 1\n"), null);
  assert.equal(endOf("[exited with code 0] and more\n"), null);
});

test("split: an ended run, a waiting run, and a lost run (file gone or too old)", () => {
  const now = Date.now();
  const ended = join(dir, "a.output");
  const waiting = join(dir, "b.output");
  writeFileSync(ended, "ℹ pass 1\n[exited with code 0]\n");
  writeFileSync(waiting, "ℹ pass 1\n");
  const runs = [
    { path: ended, at: now },
    { path: waiting, at: now },
    { path: join(dir, "gone.output"), at: now },
    { path: waiting, at: now - WAIT_MS - 1 },
  ];
  const result = split(runs, now);
  assert.deepEqual(result.ended.map((r) => r.path), [ended]);
  assert.deepEqual(result.waiting, [{ path: waiting, at: now }]);
});
