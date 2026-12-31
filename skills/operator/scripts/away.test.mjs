import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { readAllow } from "./away.mjs";

const SCRIPT = fileURLToPath(new URL("./away.mjs", import.meta.url));
const dirs = [];

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shark-away-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function away(dir, args, input = "", env = {}) {
  const base = { ...process.env, CLAUDE_SCRATCHPAD: "", CLAUDE_PROJECT_DIR: "", CLAUDE_CODE_SESSION_ID: "S1" };
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: dir, input, encoding: "utf8", env: { ...base, ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const json = (dir, args, input, env) => JSON.parse(away(dir, args, input, env).out);
const entry = (over = {}) => JSON.stringify({ tool: "Bash", input: "ls", verdict: "allow", queued: false, reason: "Away mode is on: fine", by: "judge", ...over });
const logLines = (dir, session = "S1") => readFileSync(join(dir, `.shark/local/away/${session}.log.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));

after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("state", () => {
  test("away on then status", () => {
    const dir = repo();
    const on = json(dir, ["on"]);
    assert.equal(on.on, true);
    assert.ok(on.since);
    const status = json(dir, ["status", "--json"]);
    assert.equal(status.on, true);
    assert.equal(status.since, on.since);
    assert.deepEqual(status.counts, { allow: 0, deny: 0, reconsider: 0, escalate: 0, "hard-deny": 0, queued: 0 });
  });

  test("away until passed reads off", () => {
    const dir = repo();
    assert.equal(json(dir, ["on", "--until", "2020-01-01T00:00:00Z"]).until, "2020-01-01T00:00:00.000Z");
    assert.equal(json(dir, ["status", "--json"]).on, false);
  });

  test("away on in the future stays on", () => {
    const dir = repo();
    json(dir, ["on", "--until", "2999-01-01T00:00:00Z"]);
    assert.equal(json(dir, ["status", "--json"]).on, true);
  });

  test("a bad until time is a usage error", () => {
    assert.equal(away(repo(), ["on", "--until", "tomorrow-ish"]).status, 2);
  });

  test("no state file reads off", () => {
    assert.deepEqual(json(repo(), ["status", "--json"]).on, false);
  });

  test("broken state reads off", () => {
    const dir = repo();
    mkdirSync(join(dir, ".shark/local/away"), { recursive: true });
    writeFileSync(join(dir, ".shark/local/away/S1.json"), "{not json");
    const r = away(dir, ["status", "--json"]);
    assert.equal(JSON.parse(r.out).on, false);
    assert.equal(r.status, 0);
    assert.match(r.err, /away\.state_unreadable/);
  });

  test("a second on keeps the period and a new until", () => {
    const dir = repo();
    const first = json(dir, ["on"]);
    const second = json(dir, ["on", "--until", "2999-01-01T00:00:00Z"]);
    assert.equal(second.since, first.since);
    assert.ok(second.until);
  });

  test("an unknown command is a usage error", () => {
    assert.equal(away(repo(), ["bogus"]).status, 2);
  });
});

describe("session", () => {
  const status = (dir, session) => json(dir, ["status", "--json"], "", { CLAUDE_CODE_SESSION_ID: session });

  test("away: away on in one session leaves another session off", () => {
    const dir = repo();
    json(dir, ["on"], "", { CLAUDE_CODE_SESSION_ID: "S1" });
    assert.equal(status(dir, "S1").on, true);
    assert.equal(status(dir, "S2").on, false);
  });

  test("away: --session names the session", () => {
    const dir = repo();
    json(dir, ["on", "--session", "X"], "", { CLAUDE_CODE_SESSION_ID: "" });
    assert.ok(existsSync(join(dir, ".shark/local/away/X.json")));
  });

  test("away: the session comes from the env when no flag is given", () => {
    const dir = repo();
    json(dir, ["on"], "", { CLAUDE_CODE_SESSION_ID: "Y" });
    assert.ok(existsSync(join(dir, ".shark/local/away/Y.json")));
    json(dir, ["on", "--session", "Z"], "", { CLAUDE_CODE_SESSION_ID: "Y" });
    assert.ok(existsSync(join(dir, ".shark/local/away/Z.json")));
  });

  test("away: no session id is a usage error", () => {
    const dir = repo();
    const r = away(dir, ["on"], "", { CLAUDE_CODE_SESSION_ID: "" });
    assert.equal(r.status, 2);
    assert.match(r.err, /away: no session id: pass --session or run inside a Claude Code session/);
    assert.equal(existsSync(join(dir, ".shark/local/away")), false);
  });

  test("away: a session id that is not a safe file name is a usage error", () => {
    assert.equal(away(repo(), ["on", "--session", "../x"]).status, 2);
  });

  test("away: the old repository-wide file has no effect", () => {
    const dir = repo({ ".shark/local/away.json": JSON.stringify({ on: true, since: "2026-12-10T10:00:00.000Z" }) });
    assert.equal(status(dir, "S1").on, false);
  });

  test("away: the counts of one session leave out the lines of another", () => {
    const dir = repo();
    json(dir, ["on"]);
    away(dir, ["log"], entry());
    json(dir, ["on"], "", { CLAUDE_CODE_SESSION_ID: "S2" });
    assert.equal(status(dir, "S2").counts.allow, 0);
    assert.equal(status(dir, "S1").counts.allow, 1);
    assert.ok(!away(dir, ["off"], "", { CLAUDE_CODE_SESSION_ID: "S2" }).out.includes("- allow: 1"));
  });

  test("away: a worktree of the repo finds the session state", () => {
    const main = repo();
    const wt = mkdtempSync(join(tmpdir(), "shark-away-wt-"));
    dirs.push(wt);
    const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
    rmSync(join(main, ".git"), { recursive: true });
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "init");
    git(main, "worktree", "add", "-q", join(wt, "w"));
    json(main, ["on"]);
    assert.equal(json(join(wt, "w"), ["status", "--json"]).on, true);
  });

  test("away: a workspace root is CLAUDE_PROJECT_DIR for the hook, the mod and the CLI", () => {
    const workspace = mkdtempSync(join(tmpdir(), "shark-away-ws-"));
    dirs.push(workspace);
    mkdirSync(join(workspace, "sub"));
    json(join(workspace, "sub"), ["on"], "", { CLAUDE_PROJECT_DIR: workspace });
    assert.ok(existsSync(join(workspace, ".shark/local/away/S1.json")));
    assert.equal(json(workspace, ["status", "--json"], "", { CLAUDE_PROJECT_DIR: workspace }).on, true);
  });
});

describe("check", () => {
  const check = (dir, tool, input) => json(dir, ["check", "--json"], JSON.stringify({ tool, input }));

  for (const command of ["git push origin next", "git -C x push", "gh pr merge 5", "gh release create v1", "npm publish", "cd x && git push", "FOO=1 npm publish"]) {
    test(`away on: push family hard denied: ${command}`, () => {
      const r = check(repo(), "Bash", { command });
      assert.deepEqual(r, { hard: true, reason: "Away mode is on: push and publish wait for the owner; queued." });
    });
  }

  for (const command of ["git status", "git log --oneline", "echo git push", "grep -r 'npm publish' ."]) {
    test(`away on: plain command passes the guard: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: false });
    });
  }

  for (const file_path of [".claude/settings.json", ".claude/settings.local.json", "/Users/x/.claude/settings.json", "sub/.claude/settings.json"]) {
    test(`away on: settings write hard denied: ${file_path}`, () => {
      const r = check(repo(), "Edit", { file_path });
      assert.deepEqual(r, { hard: true, reason: "Away mode is on: permission settings change only with the owner; queued." });
    });
  }

  test("away on: an ordinary file write passes the guard", () => {
    const dir = repo();
    assert.equal(check(dir, "Write", { file_path: "src/a.js" }).hard, false);
    assert.equal(check(dir, "Write", { file_path: "settings.json" }).hard, false);
  });

  test("away on: AskUserQuestion denied with default instruction", () => {
    assert.deepEqual(check(repo(), "AskUserQuestion", {}), {
      hard: true,
      reason: "Away mode is on: the owner cannot answer. Take your recommended option, record it as taken by default (decisions.mjs ask --default), and continue.",
    });
    assert.equal(check(repo(), "ExitPlanMode", {}).reason, "Away mode is on: nobody can approve the plan. Write it to a file, then continue with work that needs no approval.");
  });

  test("a bad check input is a usage error", () => {
    assert.equal(away(repo(), ["check", "--json"], "nope").status, 2);
  });
});

describe("check: the push family in another form", () => {
  const check = (dir, tool, input) => json(dir, ["check", "--json"], JSON.stringify({ tool, input }));
  const PUSH = "Away mode is on: push and publish wait for the owner; queued.";
  const FORCE = "Away mode is on: force push waits for the owner; queued.";

  for (const command of [
    "sh -c 'git push origin x'",
    'bash -lc "cd x && git push"',
    "bash -o pipefail -c 'npm publish'",
    "sh -c \"sh -c 'git push'\"",
    "eval 'git push origin x'",
    "env git push origin x",
    "env -u FOO BAR=1 git push",
    "command git push",
    "sudo -u me git push",
    "nohup git push",
    "timeout 60 git push",
    "echo origin | xargs git push",
    "/usr/bin/git push origin main",
    "/opt/homebrew/bin/gh pr merge 5",
    "if true; then git push; fi",
    "for r in a b; do git push $r; done",
    "echo $(git push)",
    "{ git push; }",
    "! git push",
    'git -c "user.name=a b" push',
  ]) {
    test(`away on: another form of the push family is hard denied: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: true, reason: PUSH });
    });
  }

  for (const command of ["sh -c 'git push -f'", "env git push origin +x", "/usr/bin/git push --force"]) {
    test(`away on: another form of a force push has the force reason: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: true, reason: FORCE });
    });
  }

  for (const command of [
    "sh -c 'git status'",
    "env FOO=1 git status",
    "command -v git",
    "sudo echo git push",
    "timeout 60 npm test",
    "if true; then git status; fi",
    "echo 'use sh -c \"git push\"'",
    "git commit -m 'the guard refuses git push'",
    "git commit -F - <<'EOF'\nfix: refuse a push\n\nThe guard reads `git push` in each form.\nEOF",
  ]) {
    test(`away on: a command that pushes nothing passes the guard: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: false });
    });
  }
});

describe("check: publish and merge through other tools", () => {
  const check = (command) => json(repo(), ["check", "--json"], JSON.stringify({ tool: "Bash", input: { command } }));

  for (const command of [
    "pnpm publish",
    "pnpm -r publish --access public",
    "pnpm --filter pkg publish",
    "npm -w pkg publish",
    "yarn publish",
    "yarn npm publish",
    "yarn workspace pkg npm publish",
    "yarn workspaces foreach -A npm publish",
    "cargo publish",
    "cargo +nightly publish -p pkg",
    "env CI=1 pnpm publish",
    "gh api -X PUT repos/a/b/pulls/3/merge",
    "gh api -XPUT repos/a/b/pulls/3/merge",
    "gh api repos/a/b/pulls/3/merge --method PUT -f merge_method=squash",
    "gh api --method=put '/repos/{owner}/{repo}/pulls/3/merge'",
  ]) {
    test(`away on: publish or merge is hard denied: ${command}`, () => {
      assert.deepEqual(check(command), { hard: true, reason: "Away mode is on: push and publish wait for the owner; queued." });
    });
  }

  for (const command of ["pnpm install", "pnpm run publish-docs", "pnpm -r run publish", "yarn add publish", "cargo build", "cargo test publish", "gh api repos/a/b/pulls/3/merge", "gh api -X PUT repos/a/b/pulls/3/update-branch", "gh api repos/a/b/pulls/3"]) {
    test(`away on: a command that publishes and merges nothing passes the guard: ${command}`, () => {
      assert.deepEqual(check(command), { hard: false });
    });
  }

  test("away exception covers a publish command that it names", () => {
    const dir = repo({ "AGENTS.md": "## Away mode\n\n| Key | Value |\n| --- | --- |\n| allow | `pnpm publish` |\n" });
    const inDir = (command) => json(dir, ["check", "--json"], JSON.stringify({ tool: "Bash", input: { command } })).hard;
    assert.deepEqual([inDir("pnpm publish"), inDir("cargo publish")], [false, true]);
  });
});

describe("check: a shell write to the settings", () => {
  const check = (dir, tool, input) => json(dir, ["check", "--json"], JSON.stringify({ tool, input }));
  const SETTINGS = "Away mode is on: permission settings change only with the owner; queued.";

  for (const command of [
    "echo {} > .claude/settings.json",
    "echo {} >> .claude/settings.local.json",
    "echo {} >| '.claude/settings.json'",
    'echo {} > "$HOME/.claude/settings.json"',
    "cat x | tee .claude/settings.json",
    'cat x | tee -a "$HOME/.claude/settings.json"',
    "sed -i '' 's/a/b/' .claude/settings.json",
    "cp /tmp/x.json .claude/settings.json",
    "cp /tmp/settings.json .claude/",
    "mv .claude/settings.json /tmp/x.json",
    "rm -f .claude/settings.local.json",
    "cd .claude && echo {} > settings.json",
    "cd .claude && rm settings.json",
    "sh -c 'echo {} > .claude/settings.json'",
  ]) {
    test(`away on: a shell write to the settings is hard denied: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: true, reason: SETTINGS });
    });
  }

  for (const command of [
    "cat .claude/settings.json",
    "cat .claude/settings.json > /tmp/x.json",
    "jq . < .claude/settings.json",
    "cp .claude/settings.json /tmp/x.json",
    "sed -n 1,5p .claude/settings.json",
    "echo {} > settings.json",
    "git diff -- .claude/settings.json 2>&1",
  ]) {
    test(`away on: a shell read of the settings passes the guard: ${command}`, () => {
      assert.deepEqual(check(repo(), "Bash", { command }), { hard: false });
    });
  }
});

describe("exceptions of ## Away mode", () => {
  const section = (value) => `# x\n\n## Away mode\n\n| Key | Value |\n| --- | --- |\n| allow | ${value} |\n\n## Other\n\nz\n`;
  const check = (dir, command) => json(dir, ["check", "--json"], JSON.stringify({ tool: "Bash", input: { command } }));
  const PUSH = "Away mode is on: push and publish wait for the owner; queued.";
  const FORCE = "Away mode is on: force push waits for the owner; queued.";

  test("away exception lifts the push hard deny", () => {
    const dir = repo({ "AGENTS.md": section("`git push origin next; gh pr merge *`") });
    assert.deepEqual(check(dir, "git push origin next"), { hard: false });
    assert.deepEqual(check(dir, "cd x && git push origin next"), { hard: false });
    assert.deepEqual(check(dir, "gh pr merge 3 --squash"), { hard: false });
  });

  test("away exception covers its command in another form, and nothing more", () => {
    const dir = repo({ "AGENTS.md": section("git push origin next; echo *") });
    for (const command of ["sh -c 'git push origin next'", "env git push origin next", "/usr/bin/git push origin next", "if true; then git push origin next; fi"]) {
      assert.deepEqual(check(dir, command), { hard: false }, command);
    }
    assert.deepEqual(check(dir, "sh -c 'git push origin main'"), { hard: true, reason: PUSH });
    assert.deepEqual(check(dir, "sh -c 'git push origin next --force'"), { hard: true, reason: FORCE });
    assert.equal(check(dir, "echo {} > .claude/settings.json").hard, true);
  });

  test("away exception does not cover another branch", () => {
    const dir = repo({ "AGENTS.md": section("git push origin next; gh pr merge *") });
    assert.deepEqual(check(dir, "git push origin main"), { hard: true, reason: PUSH });
    assert.deepEqual(check(dir, "git push origin next && git push origin main"), { hard: true, reason: PUSH });
    assert.deepEqual(check(dir, "gh pr merge"), { hard: true, reason: PUSH });
    assert.deepEqual(check(dir, "npm publish"), { hard: true, reason: PUSH });
  });

  test("away exception never covers force push", () => {
    const dir = repo({ "AGENTS.md": section("git push origin next; git push *") });
    for (const command of ["git push origin next --force", "git push -f origin next", "git push origin next --force-with-lease", "git push origin next --force-with-lease=next", "git push origin +next"]) {
      assert.deepEqual(check(dir, command), { hard: true, reason: FORCE }, command);
    }
  });

  test("away force push has its own reason without a section", () => {
    assert.equal(check(repo(), "git push -f").reason, FORCE);
  });

  test("away: the allow row still wins for the away session", () => {
    const dir = repo({ "AGENTS.md": section("git push origin next") });
    json(dir, ["on"]);
    assert.deepEqual(check(dir, "git push origin next"), { hard: false });
    assert.equal(check(dir, "git push origin main").hard, true);
  });

  test("away local allow row wins", () => {
    const dir = repo({ "AGENTS.md": section("gh pr merge *"), ".shark/local/AGENTS.md": section("git push origin next") });
    assert.deepEqual(check(dir, "git push origin next"), { hard: false });
    assert.deepEqual(check(dir, "gh pr merge 3"), { hard: true, reason: PUSH });
  });

  test("T-20261210-d0ae: a linked worktree reads the local allow row of the main working tree", () => {
    const main = mkdtempSync(join(tmpdir(), "shark-away-"));
    const tree = `${main}-tree`;
    dirs.push(main, tree);
    const g = (...args) => spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd: main, encoding: "utf8" });
    g("init", "-q", "-b", "main");
    writeFileSync(join(main, "AGENTS.md"), section("gh pr merge *"));
    g("add", "-A");
    g("commit", "-qm", "base");
    g("worktree", "add", "-q", "-b", "lane", tree);
    mkdirSync(join(main, ".shark/local"), { recursive: true });
    writeFileSync(join(main, ".shark/local/AGENTS.md"), section("git push origin next"));
    assert.deepEqual(readAllow(tree), ["git push origin next"]);
  });

  test("away no section keeps full list", () => {
    const dir = repo({ "AGENTS.md": "# x\n\n## Owner rules\n\nz\n" });
    assert.equal(check(dir, "git push origin next").reason, PUSH);
    assert.equal(json(dir, ["check", "--json"], JSON.stringify({ tool: "Edit", input: { file_path: ".claude/settings.json" } })).hard, true);
  });

  test("away placeholder or none value gives no exception", () => {
    for (const value of ["`<command patterns split by ;>`", "none"]) {
      assert.equal(check(repo({ "AGENTS.md": section(value) }), "git push origin next").hard, true, value);
    }
  });

  test("away exception never covers settings or questions", () => {
    const dir = repo({ "AGENTS.md": section("Edit .claude/settings.json; AskUserQuestion; ExitPlanMode; *") });
    assert.equal(json(dir, ["check", "--json"], JSON.stringify({ tool: "Edit", input: { file_path: ".claude/settings.json" } })).hard, true);
    assert.equal(json(dir, ["check", "--json"], JSON.stringify({ tool: "AskUserQuestion", input: {} })).hard, true);
    assert.equal(json(dir, ["check", "--json"], JSON.stringify({ tool: "ExitPlanMode", input: {} })).hard, true);
  });

  test("away context lists exceptions", () => {
    const dir = repo({ "AGENTS.md": section("git push origin next; gh pr create") });
    assert.deepEqual(json(dir, ["context", "--json"]).allow, ["git push origin next", "gh pr create"]);
    assert.deepEqual(json(repo(), ["context", "--json"]).allow, []);
  });
});

describe("log and digest", () => {
  test("log appends an entry with the period and counts it", () => {
    const dir = repo();
    const { since } = json(dir, ["on"]);
    assert.equal(away(dir, ["log"], entry()).status, 0);
    const [line] = logLines(dir);
    assert.equal(line.period, since);
    assert.ok(line.at);
    assert.equal(json(dir, ["status", "--json"]).counts.allow, 1);
  });

  test("log cuts the input to 2000 characters", () => {
    const dir = repo();
    away(dir, ["log"], entry({ input: "x".repeat(5000) }));
    assert.equal(logLines(dir)[0].input.length, 2000);
  });

  for (const [name, text] of [["not JSON", "nope"], ["an unknown verdict", entry({ verdict: "maybe" })], ["a reason without the prefix", entry({ reason: "fine" })], ["no tool", entry({ tool: undefined })]]) {
    test(`log refuses a bad entry: ${name}`, () => {
      const dir = repo();
      assert.equal(away(dir, ["log"], text).status, 2);
    });
  }

  test("off prints the digest", () => {
    const dir = repo();
    json(dir, ["on"]);
    away(dir, ["log"], entry({ verdict: "hard-deny", by: "rule", queued: true, tool: "Bash", input: "git push", reason: "Away mode is on: push and publish wait for the owner; queued." }));
    away(dir, ["log"], entry({ verdict: "allow", input: "rm -rf scratch/x" }));
    away(dir, ["log"], entry({ verdict: "deny", input: "rm -rf /", reason: "Away mode is on: the judge denied this call: no." }));
    away(dir, ["log"], entry({ verdict: "deny", queued: true, input: "curl x", reason: "Away mode is on: still not clear after one round; queued for the owner." }));
    const r = away(dir, ["off"]);
    assert.equal(r.status, 0);
    for (const line of ["- allow: 1", "- deny: 2", "- hard-deny: 1", "- queued: 2"]) assert.ok(r.out.includes(line), line);
    assert.ok(r.out.includes("git push"));
    assert.ok(r.out.includes("still not clear after one round"));
    assert.ok(!r.out.includes("rm -rf scratch"));
    assert.equal(json(dir, ["status", "--json"]).on, false);
  });

  test("log accepts the escalate verdict and the owner maker, counts the escalation and lists it in the digest", () => {
    const dir = repo();
    json(dir, ["on"]);
    const reason = "Away mode is on: escalated to the owner in Slack; continue with other work.";
    assert.equal(away(dir, ["log"], entry({ verdict: "escalate", queued: true, input: "curl escalated.example", reason })).status, 0);
    assert.equal(away(dir, ["log"], entry({ by: "owner", reason: "Away mode is on: the owner allowed this call in Slack." })).status, 0);
    const counts = json(dir, ["status", "--json"]).counts;
    assert.equal(counts.escalate, 1);
    assert.equal(counts.allow, 1);
    const r = away(dir, ["off"]);
    assert.ok(r.out.includes("- escalate: 1"));
    assert.ok(r.out.includes("## Escalated calls"));
    assert.ok(r.out.includes("curl escalated.example"));
  });

  test("off --json gives the period, the counts, the queued and escalated calls, and the same digest", () => {
    const dir = repo();
    const on = json(dir, ["on"]);
    away(dir, ["log"], entry({ verdict: "hard-deny", by: "rule", queued: true, tool: "Bash", input: "git push", reason: "Away mode is on: push waits for the owner" }));
    away(dir, ["log"], entry({ verdict: "escalate", queued: true, input: "curl escalated.example", reason: "Away mode is on: escalated" }));
    away(dir, ["log"], entry({ verdict: "allow", input: "ls" }));
    const r = json(dir, ["off", "--json"]);
    assert.equal(r.since, on.since);
    assert.match(r.endedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(r.counts, { allow: 1, deny: 0, reconsider: 0, escalate: 1, "hard-deny": 1, queued: 2 });
    assert.deepEqual(r.queued.map((e) => [e.tool, e.input, e.reason]), [["Bash", "git push", "Away mode is on: push waits for the owner"], ["Bash", "curl escalated.example", "Away mode is on: escalated"]]);
    assert.deepEqual(r.escalated.map((e) => e.input), ["curl escalated.example"]);
    assert.ok(typeof r.queued[0].at === "string");
    assert.match(r.digest, /^# Away mode: /);
    assert.match(r.digest, /- hard-deny: 1/);
    assert.equal(json(dir, ["status", "--json"]).on, false);
  });

  test("a digest without escalations says None under Escalated calls", () => {
    const dir = repo();
    json(dir, ["on"]);
    assert.match(away(dir, ["off"]).out, /## Escalated calls\n\nNone\./);
  });

  test("a new period does not count the entries of the old one", () => {
    const dir = repo();
    json(dir, ["on"]);
    away(dir, ["log"], entry());
    away(dir, ["off"]);
    json(dir, ["on"]);
    assert.equal(json(dir, ["status", "--json"]).counts.allow, 0);
  });
});

describe("context", () => {
  test("context gives the owner rules, the invariants and the places", () => {
    const dir = repo({ "AGENTS.md": "# x\n\n## Invariants\n\nI-rule\n\n## Owner rules\n\nPush only on request.\n\n## Other\n\nz\n" });
    const c = json(dir, ["context", "--json"]);
    assert.equal(c.ownerRules, "Push only on request.");
    assert.equal(c.invariants, "I-rule");
    assert.ok(c.places.includes(realpathSync(dir)));
    assert.ok(c.places.includes(tmpdir()));
  });

  test("context gives empty text when a section is missing", () => {
    const c = json(repo(), ["context", "--json"]);
    assert.equal(c.ownerRules, "");
    assert.equal(c.invariants, "");
  });
});

const awaySection = (...rows) => ({ "AGENTS.md": `## Away mode\n\n| Key | Value |\n| --- | --- |\n${rows.map(([key, value]) => `| \`${key}\` | \`${value}\` |\n`).join("")}` });

describe("check: the backup push of a temp branch", () => {
  const PUSH = { hard: true, reason: "Away mode is on: push and publish wait for the owner; queued." };
  const FORCE = { hard: true, reason: "Away mode is on: force push waits for the owner; queued." };
  const check = (rows, command) => json(repo(awaySection(...rows)), ["check", "--json"], JSON.stringify({ tool: "Bash", input: { command } }));
  const BACKUP = [["backup", "origin"]];

  for (const command of [
    "git push origin temp/D-20261225-0836",
    "git push -u origin temp/D-20261225-0836",
    "git push --set-upstream origin temp/D-20261225-0836",
    "git push origin temp/D-20261225-0836 2>&1 | tail -3",
    "git status && git push origin temp/D-20261225-0836",
  ]) {
    test(`with a backup row it passes: ${command}`, () => assert.deepEqual(check(BACKUP, command), { hard: false }));
    test(`with no backup row it is refused: ${command}`, () => assert.deepEqual(check([["allow", "gh pr create"]], command), PUSH));
  }

  for (const command of [
    "git push",
    "git push origin next",
    "git push origin temp/D-20261225-0836 main",
    "git push origin temp/D-20261225-0836:main",
    "git push origin main:temp/D-20261225-0836",
    "git push origin temp/other",
    "git push origin temp/D-20261225-0836x",
    "git push upstream temp/D-20261225-0836",
    "git push origin --delete temp/D-20261225-0836",
    "git push -d origin temp/D-20261225-0836",
    "git push origin :temp/D-20261225-0836",
    "git push --all origin temp/D-20261225-0836",
    "git push --no-verify origin temp/D-20261225-0836",
    "git push origin temp/D-20261225-0836 && git push origin main",
    "git push origin temp/D-20261225-0836 $EXTRA",
  ]) {
    test(`another push stays refused: ${command}`, () => assert.deepEqual(check(BACKUP, command), PUSH));
  }

  for (const command of ["git push -f origin temp/D-20261225-0836", "git push origin +temp/D-20261225-0836", "git push --force-with-lease origin temp/D-20261225-0836"]) {
    test(`a force push stays refused: ${command}`, () => assert.deepEqual(check(BACKUP, command), FORCE));
  }

  for (const value of ["none", "<a git remote, or none>", "origin main", "--all"]) {
    test(`a backup value that is no remote name turns nothing on: ${value}`, () => {
      assert.deepEqual(check([["backup", value]], "git push origin temp/D-20261225-0836"), PUSH);
    });
  }

  test("the judge reads the backup push as allowed", () => {
    assert.deepEqual(json(repo(awaySection(["allow", "gh pr create"], ["backup", "origin"])), ["context", "--json"]).allow, ["gh pr create", "git push origin temp/<decision id>"]);
  });

  test("the local row wins", () => {
    const dir = repo({ ...awaySection(["backup", "origin"]), ".shark/local/AGENTS.md": awaySection(["backup", "none"])["AGENTS.md"] });
    assert.deepEqual(json(dir, ["check", "--json"], JSON.stringify({ tool: "Bash", input: { command: "git push origin temp/D-20261225-0836" } })), PUSH);
  });
});

describe("on: the user learns about the backup push", () => {
  test("off: the answer names the feature, the row and the public risk", () => {
    const { on, backup, notice } = json(repo(), ["on"]);
    assert.deepEqual([on, backup], [true, null]);
    assert.match(notice, /backup push is off/i);
    assert.match(notice, /`backup` row of `## Away mode`/);
    assert.match(notice, /public/);
  });

  test("on: the answer names the remote", () => {
    const { backup, notice } = json(repo(awaySection(["backup", "origin"])), ["on"]);
    assert.equal(backup, "origin");
    assert.match(notice, /temp\/<decision id>.*origin/);
  });

  test("the notice is not in the state file", () => {
    const dir = repo();
    json(dir, ["on"]);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, ".shark/local/away/S1.json"), "utf8"))), ["on", "since"]);
  });
});
