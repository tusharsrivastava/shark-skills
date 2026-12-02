import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide } from "./wide-commits.mjs";

const HOOK = fileURLToPath(new URL("./wide-commits.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// a repository with main, and a branch with one commit of `width` files
function repo(width) {
  const dir = mkdtempSync(join(tmpdir(), "wide-commits-test-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README"), "r\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "work");
  for (let i = 0; i < width; i++) writeFileSync(join(dir, `f${i}.js`), `${i}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat: everything at once");
  return dir;
}

const bash = (dir, command) => ({ tool_name: "Bash", cwd: dir, tool_input: { command } });

describe("decide", () => {
  test("asks before gh pr create when a commit is wide", () => {
    const reason = decide(bash(repo(6), 'gh pr create --title "x" --body "y"'), {});
    assert.match(reason, /1 commit\(s\) of this branch change 6 or more files/);
    assert.match(reason, /feat: everything at once/);
  });

  test("passes a narrow branch, other commands and other tools", () => {
    const narrow = repo(5);
    assert.equal(decide(bash(narrow, "gh pr create --fill"), {}), null);
    const wide = repo(6);
    assert.equal(decide(bash(wide, "gh pr list"), {}), null);
    assert.equal(decide(bash(wide, "echo gh pr creates"), {}), null);
    assert.equal(decide({ tool_name: "Read", cwd: wide, tool_input: { file_path: "x" } }, {}), null);
  });

  test("finds the command inside a chain", () => {
    assert.notEqual(decide(bash(repo(6), "git push -u origin work && gh pr create --fill"), {}), null);
  });

  test("uses --base, the limit from the environment, and 0 turns it off", () => {
    const dir = repo(6);
    assert.notEqual(decide(bash(dir, "gh pr create --base main --fill"), {}), null);
    assert.equal(decide(bash(dir, "gh pr create --fill"), { SHARK_WIDE_COMMIT_FILES: "7" }), null);
    assert.equal(decide(bash(dir, "gh pr create --fill"), { SHARK_WIDE_COMMIT_FILES: "0" }), null);
  });

  test("in a multi-repo workspace, a cd before gh pr create names the repository", () => {
    // The session folder is the workspace; the pull request opens in a repository inside it or next to it.
    const api = repo(6);
    const ws = mkdtempSync(join(dirname(api), "wide-commits-ws-"));
    dirs.push(ws);
    assert.notEqual(decide(bash(ws, `cd ../${basename(api)} && gh pr create --fill`), {}), null);
    assert.notEqual(decide(bash(ws, `cd "${api}"; git push -u origin work; gh pr create --fill`), {}), null);
    assert.equal(decide(bash(ws, "gh pr create --fill"), {}), null, "no cd: the workspace itself");
  });

  // Changed expectation (D-20261201-beb8, row W1): the session branch decides for a folder that is not known.
  test("W1: an unknown folder asks only when the session branch has a wide commit", () => {
    const api = repo(6);
    const clean = repo(1);
    for (const cd of ['cd "${WT%/}"', "cd $(pwd)/api", "cd `pwd`", "cd -", "cd", `pushd ${api}`]) {
      for (const join of [" && ", "\n"]) {
        assert.equal(decide(bash(clean, `WT=${api}; ${cd}${join}gh pr create --fill`), {}), null, cd);
        const reason = decide(bash(api, `${cd}${join}gh pr create --fill`), {});
        assert.match(reason ?? "", /everything at once.*folder of this command is not known/, cd);
      }
    }
    assert.notEqual(decide(bash(clean, `cd "$WT"; cd "${api}" && gh pr create --fill`), {}), null, "a literal path after it is known");
    assert.match(decide(bash(clean, `cd "${api}" && gh pr create --fill`), {}), /everything at once/, "a quoted path is a path");
    const known = decide(bash(clean, `WT=${api}; cd "$WT" && gh pr create --fill`), {});
    assert.match(known ?? "", /everything at once/, "a literal assignment of the same command gives the folder");
    assert.doesNotMatch(known, /folder of this command is not known/);
  });

  test("S5: a missing folder is the session folder for a pull request", () => {
    const api = repo(6);
    for (const c of ["cd nope; gh pr create --fill", "cd nope\ngh pr create --fill"]) {
      assert.match(decide(bash(api, c), {}) ?? "", /everything at once.*folder of this command is not known/, c);
    }
    assert.equal(decide(bash(api, "cd /nope && gh pr create --fill"), {}), null, "a pull request that cannot run");
    assert.equal(decide(bash(repo(1), "cd nope; gh pr create --fill"), {}), null, "a narrow session branch");
  });

  test("W1: a cd on its own line, quoted text and a heredoc are read as the shell reads them", () => {
    const api = repo(6);
    const clean = repo(1);
    assert.match(decide(bash(clean, `set -e\ncd "${api}"\ngh pr create --fill`), {}) ?? "", /everything at once/);
    assert.equal(decide(bash(api, 'git commit -m "then gh pr create --fill"'), {}), null);
    assert.equal(decide(bash(api, "cat > n.md <<'EOF'\ngh pr create --fill\nEOF"), {}), null);
    assert.notEqual(decide(bash(api, 'gh pr create --base "main" --fill'), {}), null);
    assert.equal(decide(bash(api, "gh pr create --base=work --fill"), {}), null, "the base is this branch: no commit of its own");
  });

  test("an unknown folder is silent where the hook would not check: no git, or the hook is off", () => {
    const nogit = mkdtempSync(join(tmpdir(), "wide-commits-nogit-"));
    dirs.push(nogit);
    assert.equal(decide(bash(nogit, 'cd "$WT" && gh pr create --fill'), {}), null);
    assert.equal(decide(bash(repo(1), 'cd "$WT" && gh pr create --fill'), { SHARK_WIDE_COMMIT_FILES: "0" }), null);
  });

  test("outside a repository the call continues", () => {
    const dir = mkdtempSync(join(tmpdir(), "wide-commits-norepo-"));
    dirs.push(dir);
    assert.equal(decide(bash(dir, "gh pr create --fill"), {}), null);
  });
});

describe("hook process", () => {
  test("prints an ask decision, and nothing for a narrow branch", () => {
    const wide = spawnSync("node", [HOOK], { input: JSON.stringify(bash(repo(6), "gh pr create --fill")), encoding: "utf8" });
    assert.equal(wide.status, 0);
    const out = JSON.parse(wide.stdout).hookSpecificOutput;
    assert.equal(out.permissionDecision, "ask");
    assert.equal(out.hookEventName, "PreToolUse");
    const narrow = spawnSync("node", [HOOK], { input: JSON.stringify(bash(repo(2), "gh pr create --fill")), encoding: "utf8" });
    assert.equal(narrow.status, 0);
    assert.equal(narrow.stdout, "");
    const bad = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8" });
    assert.equal(bad.status, 0);
  });
});
