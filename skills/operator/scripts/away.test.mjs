import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./away.mjs", import.meta.url));
const dirs = [];

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shark-away-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function away(dir, args, input = "") {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: dir, input, encoding: "utf8", env: { ...process.env, CLAUDE_SCRATCHPAD: "" } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const json = (dir, args, input) => JSON.parse(away(dir, args, input).out);
const entry = (over = {}) => JSON.stringify({ tool: "Bash", input: "ls", verdict: "allow", queued: false, reason: "Away mode is on: fine", by: "judge", ...over });
const logLines = (dir) => readFileSync(join(dir, ".shark/local/away-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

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
    assert.deepEqual(status.counts, { allow: 0, deny: 0, reconsider: 0, "hard-deny": 0, queued: 0 });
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
    mkdirSync(join(dir, ".shark/local"), { recursive: true });
    writeFileSync(join(dir, ".shark/local/away.json"), "{not json");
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

describe("check", () => {
  const check = (dir, tool, input) => json(dir, ["check", "--json"], JSON.stringify({ tool, input }));

  for (const command of ["git push origin next", "git push -f", "git -C x push", "gh pr merge 5", "gh release create v1", "npm publish", "cd x && git push", "FOO=1 npm publish"]) {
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
