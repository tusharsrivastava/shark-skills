import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProject, testAnswer } from "../skills/code-health/scripts/health.mjs";
import { handle } from "./test-results.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const GATE = "node --test src/";
const AGENTS = ["## Commands", "", "| Key | Command | Note |", "| --- | --- | --- |", `| \`gate:fast\` | \`${GATE}\` | |`, ""].join("\n");
const GREEN = "ℹ tests 1\nℹ pass 1\nℹ fail 0\n";
const RED = "ℹ tests 1\nℹ pass 0\nℹ fail 1\n";

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "bg-runs-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": AGENTS, "src/a.mjs": "export const a = 1;\n", ".gitignore": ".out/\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const out = join(dir, ".out");
  mkdirSync(out);
  return { dir, outputPath: join(out, "b1.output") };
}

const started = (dir, outputPath, command = GATE) => ({
  hook_event_name: "PostToolUse",
  tool_name: "Bash",
  cwd: dir,
  tool_input: { command, run_in_background: true },
  tool_response: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "b1", backgroundOutputPath: outputPath },
});

const state = (dir) => testAnswer(loadProject(dir)).state;

describe("a test run in the background (T-20261203-176c)", () => {
  test("a green gate run in the background makes the code green when its output file ends", async () => {
    const { dir, outputPath } = repo();
    writeFileSync(outputPath, "");
    await handle(started(dir, outputPath));
    assert.equal(state(dir), "stale", "still running: no result yet");
    writeFileSync(outputPath, `${GREEN}\n[exited with code 0]\n`);
    assert.equal(state(dir), "green");
  });

  test("a red gate run in the background makes the code red", async () => {
    const { dir, outputPath } = repo();
    await handle(started(dir, outputPath));
    writeFileSync(outputPath, `${RED}\n[exited with code 1]\n`);
    assert.equal(state(dir), "red");
  });

  test("a source edit while the run is in the background drops its result: the code stays stale", async () => {
    const { dir, outputPath } = repo();
    await handle(started(dir, outputPath));
    write(dir, { "src/a.mjs": "export const a = 2;\n" });
    writeFileSync(outputPath, `${GREEN}\n[exited with code 0]\n`);
    assert.equal(state(dir), "stale");
  });

  test("a background command that runs no tests is not watched", async () => {
    const { dir, outputPath } = repo();
    await handle(started(dir, outputPath, "sleep 1"));
    writeFileSync(outputPath, `${GREEN}\n[exited with code 0]\n`);
    assert.equal(state(dir), "stale");
  });
});
