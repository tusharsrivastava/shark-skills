import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// Review round 3, lane 1 F1 (D-20261201-80e2): a blank that is no shell blank (a carriage return, a no-break space) made
// the step reader loop without end, so each Bash hook ran until it was killed. Each case is a process with a time limit.
const LIMIT_MS = 8000;
const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const AGENTS = `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n| \`gate:fast\` | \`node --test\` | |\n`;
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "odd-blanks-"));
  dirs.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  const write = (name, text) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git("config", k, v);
  write("AGENTS.md", AGENTS);
  write("src/q.py", "x = 1\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  write("src/q.py", "x = 2\n");
  git("add", "-A");
  return dir;
}

function run(name, cwd, command) {
  const input = JSON.stringify({ tool_name: "Bash", hook_event_name: "PreToolUse", session_id: "s", cwd, tool_input: { command }, tool_response: { stdout: "", stderr: "" } });
  return spawnSync("node", ["--max-old-space-size=1024", fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))], { input, encoding: "utf8", timeout: LIMIT_MS });
}

describe("a command with a blank that is no shell blank", () => {
  const COMMANDS = { "a no-break space": "echo Terminé !", "an ideographic space": "echo a　b", "a carriage return": "ls\r\npwd", "a byte order mark": "﻿ls" };
  for (const [what, command] of Object.entries(COMMANDS)) {
    for (const name of ["stale-checks", "wide-commits", "test-results"]) {
      test(`${name} ends: ${what}`, () => assert.equal(run(name, repo(), command).status, 0));
    }
  }
  for (const command of ["git add -A\r\ngit commit -m x\r\n", "git commit -m fix it"]) {
    test(`the gate answers: ${JSON.stringify(command)}`, () => assert.match(run("stale-checks", repo(), command).stdout, /deny/));
  }
});
