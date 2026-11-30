import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main as health } from "../skills/code-health/scripts/health.mjs";
import { decide, isGated } from "./stale-checks.mjs";

// D-20261130-5803: the model may say later at a stop, but not at git push or gh pr create.
const HOOK = fileURLToPath(new URL("./stale-checks.mjs", import.meta.url));
const TD = fileURLToPath(new URL("../skills/code-health/scripts/testdata/", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const SAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = ?", (x,))\n`;
const UNSAFE = `def find(db, x):\n    return db.execute("SELECT 1 WHERE id = " + x)\n`;
const AGENTS = `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n`;

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** A clone with one commit that is not pushed. */
function branch(text, agents = AGENTS) {
  const parent = mkdtempSync(join(tmpdir(), "stale-checks-"));
  dirs.push(parent);
  const dir = join(parent, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(parent, "origin.git")]);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  write(dir, { "AGENTS.md": agents, "src/q.py": SAFE });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "remote", "add", "origin", join(parent, "origin.git"));
  git(dir, "push", "-q", "-u", "origin", "main");
  write(dir, { "src/q.py": text });
  git(dir, "commit", "-qam", "work");
  return dir;
}
const call = (dir, command) => ({ tool_name: "Bash", tool_input: { command }, cwd: dir });

describe("which commands", () => {
  test("git push and gh pr create, also after other steps and with -C", () => {
    for (const c of ["git push", "git push origin next", "cd x && git push -u origin b", "git -C ../api push", "gh pr create --fill", "FOO=1 git push"]) assert.equal(isGated(c), true, c);
  });
  test("not a dry run, and not the words in a message, a search or a heredoc", () => {
    for (const c of ["git push --dry-run", "git commit -m 'then git push'", 'echo "gh pr create"', "grep 'git push' README.md", "git status", "git commit -F - <<'EOF'\ngit push later\nEOF"]) assert.equal(isGated(c), false, c);
  });
});

describe("the push gate", () => {
  test("work that is not reviewed: asks, names the files and the command", async () => {
    const dir = branch(SAFE + "# x\n");
    const reason = await decide(call(dir, "git push"));
    assert.match(reason, /1 file \(src\/q\.py\)/);
    assert.match(reason, /review --base [0-9a-f]{7,}/);
    assert.ok(await decide(call(dir, "gh pr create --fill")));
  });

  test("after the review against the same base: silent", async () => {
    const dir = branch(SAFE + "# x\n");
    health(["review", "--base", git(dir, "rev-parse", "@{u}")], dir);
    assert.equal(await decide(call(dir, "git push")), null);
  });

  test("a finding that is not fixed or accepted: asks", async () => {
    const dir = branch(UNSAFE);
    health(["review", "--base", git(dir, "rev-parse", "@{u}")], dir);
    assert.match(await decide(call(dir, "git push")), /1 open finding/);
  });

  test("silent: not opted in, hook.review off, nothing to push, another command", async () => {
    assert.equal(await decide(call(branch(UNSAFE, "# no rows\n"), "git push")), null);
    const off = `${AGENTS}\n## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| \`hook.review\` | \`off\` |\n`;
    assert.equal(await decide(call(branch(UNSAFE, off), "git push")), null);
    const pushed = branch(UNSAFE);
    git(pushed, "push", "-q");
    assert.equal(await decide(call(pushed, "git push")), null);
    assert.equal(await decide(call(branch(UNSAFE), "git status")), null);
  });

  test("the folder of the command counts: cd and git -C", async () => {
    const dir = branch(UNSAFE);
    assert.ok(await decide(call(dirname(dir), "cd work && git push")));
    assert.ok(await decide(call(dirname(dir), "git -C work push")));
  });

  test("a new branch without an upstream is compared with the main branch", async () => {
    const dir = branch(`${SAFE}# w\n`);
    git(dir, "push", "-q");
    git(dir, "checkout", "-qb", "topic");
    write(dir, { "src/q.py": UNSAFE });
    git(dir, "commit", "-qam", "topic");
    assert.match(await decide(call(dir, "git push -u origin topic")), /src\/q\.py/);
  });

  test("the process prints an ask decision", () => {
    const dir = branch(UNSAFE);
    const r = spawnSync("node", [HOOK], { input: JSON.stringify(call(dir, "git push")), encoding: "utf8" });
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual([spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" }).status, spawnSync("node", [HOOK], { input: "nope", encoding: "utf8" }).stdout], [0, ""]);
  });
});
