import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { frontmatter, grade, traceFacts } from "./runner.mjs";

const dir = mkdtempSync(join(tmpdir(), "bench-runner-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("frontmatter: JSON values, strings, and the body", () => {
  const { meta, body } = frontmatter('---\nruns: 1\ntags: ["bench", "go"]\ntype: "regex"\nmatch: contains\n---\n\n/shark:init\n');
  assert.deepEqual(meta, { runs: 1, tags: ["bench", "go"], type: "regex", match: "contains" });
  assert.equal(body, "/shark:init");
});

test("grade: a file target, the last message, not_contains, a missing file", () => {
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "AGENTS.md"), "| `gate:fast` | `make test` |\n");
  const file = { type: "regex", target: { source: "file", path: "AGENTS.md" }, match: "contains", pattern: "^\\|\\s*`gate:fast`", flags: "m" };
  assert.equal(grade(file, dir, "").passed, true);
  assert.equal(grade({ ...file, match: "not_contains" }, dir, "").passed, false);
  assert.equal(grade({ type: "regex", target: "last_message", match: "not_contains", pattern: "not verified", flags: "i" }, dir, "All Verified.").passed, true);
  assert.equal(grade({ type: "regex", target: "last_message", match: "not_contains", pattern: "not verified", flags: "i" }, dir, "Not verified: x").passed, false);
  assert.equal(grade({ ...file, target: { source: "file", path: "nope.md" } }, dir, "").passed, false);
  assert.equal(grade({ type: "llm" }, dir, "").passed, false, "an unsupported grader fails, never passes silently");
  assert.equal(grade({ type: "regex", target: "trace", match: "not_contains", pattern: "hook error" }, dir, "", "PreToolUse:Bash hook error").passed, false);
  assert.equal(grade({ type: "regex", target: "trace", match: "not_contains", pattern: "hook error" }, dir, "hook error", "clean").passed, true, "the trace, not the last message");
});

test("traceFacts: the last result event gives the reply, the cost and the turns", () => {
  const trace = [JSON.stringify({ type: "assistant" }), "not json", JSON.stringify({ type: "result", result: "Done.", total_cost_usd: 0.3, num_turns: 12 })].join("\n");
  assert.deepEqual(traceFacts(trace), { lastMessage: "Done.", costUsd: 0.3, turns: 12, isError: false });
});
