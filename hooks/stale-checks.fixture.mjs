// The repositories and helpers that the stale-checks tests share. Each distinct repository is built one time and then copied.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { main as health, recordTestRun } from "../skills/code-health/scripts/health.mjs";
import { decide } from "./stale-checks.mjs";

const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
export const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

export const SAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = ?", (x,))\n`;
export const UNSAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = " + x)\n`;
export const AGENTS = `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n`;

export function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

const newParent = () => {
  const parent = mkdtempSync(join(tmpdir(), "stale-checks-"));
  dirs.push(parent);
  return parent;
};

/** Builds a clone with one commit that is not pushed; the remote is `origin.git` next to it. */
function build(text, agents) {
  const parent = newParent();
  const dir = join(parent, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(parent, "origin.git")]);
  git(join(parent, "origin.git"), "config", "maintenance.auto", "false");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"], ["maintenance.auto", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": agents, "src/q.py": SAFE, "src/q.test.mjs": 'import { test } from "node:test";\ntest("q", () => {});\n' }); // a run of 0 tests is not green (D-20261201-7580)
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "remote", "add", "origin", join(parent, "origin.git"));
  git(dir, "push", "-q", "-u", "origin", "main");
  write(dir, { "src/q.py": text });
  git(dir, "commit", "-qam", "work");
  return parent;
}

const built = new Map();

/** A clone with one commit that is not pushed. */
export function branch(text, agents = AGENTS) {
  const key = JSON.stringify([text, agents]);
  if (!built.has(key)) built.set(key, build(text, agents));
  const source = built.get(key);
  const parent = newParent();
  cpSync(source, parent, { recursive: true });
  const dir = join(parent, "work");
  const config = join(dir, ".git", "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll(source, parent));
  git(dir, "update-index", "-q", "--refresh"); // the copied files have new inodes
  return dir;
}

export const call = (dir, command) => ({ tool_name: "Bash", tool_input: { command }, cwd: dir });

export const work = (text = SAFE + "# new\n", agents = AGENTS) => {
  const dir = branch(SAFE + "# x\n", agents);
  write(dir, { "src/q.py": text });
  git(dir, "add", "-A");
  return dir;
};
export const reviewed = (dir) => (health(["review"], dir), dir);
export const tested = (dir, out = "==== 3 passed in 0.1s ====") => (recordTestRun(dir, "pytest", out), dir);
export const commit = (dir, command = "git commit -m x") => decide(call(dir, command));
