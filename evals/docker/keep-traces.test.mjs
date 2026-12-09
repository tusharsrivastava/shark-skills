import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "keep-traces.sh");

function workspace(tmp, name, sealedMode) {
  const ws = join(tmp, name);
  mkdirSync(join(ws, "out"), { recursive: true });
  writeFileSync(join(ws, "out", "trace.jsonl"), `{"ws":"${name}"}\n`);
  mkdirSync(join(ws, "sealed", "home", "repo"), { recursive: true });
  writeFileSync(join(ws, "sealed", "home", "repo", "big.bin"), "x".repeat(1024));
  chmodSync(join(ws, "sealed"), sealedMode);
  chmodSync(ws, 0o500);
}

test("the traces of each workspace are kept and the rest is deleted, also behind a mode 000 folder", () => {
  const root = mkdtempSync(join(tmpdir(), "keep-traces-"));
  try {
    const tmp = join(root, "tmp");
    const traces = join(root, "traces");
    workspace(tmp, "claude-eval-a", 0o000);
    workspace(tmp, "claude-eval-b", 0o755);
    mkdirSync(join(tmp, "other"), { recursive: true });
    execFileSync("bash", [script, tmp, traces]);
    assert.equal(existsSync(tmp), false);
    assert.equal(readFileSync(join(traces, "claude-eval-a", "trace.jsonl"), "utf8"), '{"ws":"claude-eval-a"}\n');
    assert.equal(readFileSync(join(traces, "claude-eval-b", "trace.jsonl"), "utf8"), '{"ws":"claude-eval-b"}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing temp folder is not an error and makes no traces folder", () => {
  const root = mkdtempSync(join(tmpdir(), "keep-traces-"));
  try {
    execFileSync("bash", [script, join(root, "absent"), join(root, "traces")]);
    assert.equal(existsSync(join(root, "traces")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
