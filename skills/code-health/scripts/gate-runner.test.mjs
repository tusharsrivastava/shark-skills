import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProject, recordStagedRun, recordTestRun, redRuns, stagedFingerprint, testAnswer } from "./health.mjs";
import { loadNote } from "./gate-runner.mjs";
import { readTestSteps } from "./test-runs.mjs";

const HEALTH = fileURLToPath(new URL("./health.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

const PASS = 'import { test } from "node:test";\ntest("a", () => {});\n';
const FAIL = 'import { test } from "node:test";\ntest("b", () => { throw new Error("boom"); });\n';
const SLEEPER = 'import { writeFileSync } from "node:fs";\nwriteFileSync("pid", String(process.pid));\nwriteFileSync("started", "1");\nsetTimeout(() => {}, 60000);\n';
const MARKERS = "m2\npid\nstarted\n";
const FILES = { "a.test.mjs": PASS, "b.test.mjs": PASS, "fail.test.mjs": FAIL, "sleeper.mjs": SLEEPER, "sleeper.test.mjs": SLEEPER, ".gitignore": MARKERS };

const agents = (rows) => `# AGENTS.md: demo\n\n## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n${Object.entries(rows).map(([key, cmd]) => `| \`${key}\` | ${cmd} | |`).join("\n")}\n`;
const spans = (...commands) => commands.map((c) => `\`${c}\``).join(" and ");

function repo(rows, files = {}, { init = true } = {}) {
  const dir = scratch("gate-runner-");
  if (init) {
    git(dir, "init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  }
  write(dir, { "AGENTS.md": agents(rows), ...FILES, ...files });
  if (init) {
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
  }
  return dir;
}

const dataDir = scratch("gate-data-");
const envOf = (extra = {}) => ({ ...process.env, NODE_TEST_CONTEXT: undefined, CLAUDE_PLUGIN_DATA: dataDir, ...extra });
const gate = (dir, args, extra) => spawnSync("node", [HEALTH, "gate", ...args], { cwd: dir, encoding: "utf8", env: envOf(extra) });
const json = (r) => JSON.parse(r.stdout);
const answer = (dir) => testAnswer(loadProject(dir), "working");
const lines = (r) => r.stdout.trimEnd().split("\n");
const gateDirs = (dir, key = "gate-fast") => {
  const root = join(dir, ".git", "shark-health", "gate");
  return existsSync(root) ? readdirSync(root).filter((n) => n.startsWith(`${key}-`)).sort() : [];
};
const recordOf = (dir) => {
  const file = join(dir, ".git", "shark-health", "tests.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
};
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const TWO_GREEN = spans("node --test a.test.mjs", "node --test b.test.mjs");

describe("gate runner: steps and the record", () => {
  test("gate runner: green steps record a whole green gate", () => {
    const dir = repo({ "gate:fast": TWO_GREEN });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = lines(r);
    assert.match(out.find((l) => l.startsWith("  step 1:")), /^  step 1: ok \(.* s, 1 passed, 0 failed\): node --test a\.test\.mjs$/);
    assert.match(out.find((l) => l.startsWith("  step 2:")), /^  step 2: ok \(/);
    assert.match(out.at(-1), /^  tests: green \(whole\)/);
    assert.ok(out.length <= 30);
    const { state, coverage } = answer(dir);
    assert.deepEqual([state, coverage], ["green", "whole"]);
  });

  test("gate runner: a red step stops the later steps", () => {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test --test-reporter=tap fail.test.mjs", "node -e \"require('node:fs').writeFileSync('m3','')\"") });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /^ {2}step 3: not run: /m);
    assert.equal(existsSync(join(dir, "m3")), false);
    assert.equal(answer(dir).state, "red");
    assert.match(r.stdout, /^ {2}failing: not ok 1 /m);
    const [folder] = gateDirs(dir);
    assert.match(r.stdout, new RegExp(`^ {2}log: .*${folder}/step-2\\.log$`, "m"));
  });

  test("gate runner: --keep-going runs every step", () => {
    const dir = repo({ "gate:fast": spans("node --test fail.test.mjs", "node -e \"require('node:fs').writeFileSync('m2','')\"") });
    const r = gate(dir, ["fast", "--keep-going"]);
    assert.equal(r.status, 1);
    assert.equal(existsSync(join(dir, "m2")), true);
    assert.equal(answer(dir).state, "red");
  });

  test("gate runner: a lint step and a runner give the same coverage as the row in one command", () => {
    const lint = 'node -e "process.exit(0)"';
    const row = { "gate:fast": spans(lint, "node --test a.test.mjs") };
    const dir = repo(row);
    assert.equal(gate(dir, ["fast"]).status, 0);
    const other = repo(row);
    recordTestRun(other, `${lint} && node --test a.test.mjs`, "ℹ pass 1\nℹ fail 0\n", { exit: "ok" });
    assert.deepEqual([answer(dir).state, answer(dir).coverage], [answer(other).state, answer(other).coverage]);
    assert.equal(answer(dir).coverage, "whole");
  });

  test("gate runner: a failed lint step is a red run that can be dismissed", () => {
    const dir = repo({ "gate:fast": spans('node -e "process.exit(1)"', "node --test a.test.mjs") });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^ {2}step 2: not run: /m);
    const [red] = redRuns(loadProject(dir), "working");
    assert.equal(red.canDismiss, true);
  });

  test("gate runner: a placeholder takes the values", () => {
    const dir = repo({ "gate:scoped": "`node --test <paths>`" });
    const ok = gate(dir, ["scoped", "a.test.mjs"]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "partial"]);
    assert.equal(gate(dir, ["scoped"]).status, 2);
    assert.equal(gate(repo({ "gate:fast": "`node --test a.test.mjs`" }), ["fast", "a.test.mjs"]).status, 2);
  });

  test("gate runner: plain go test counts by its own exit code", () => {
    const bin = scratch("gate-bin-");
    write(bin, { go: "#!/bin/sh\nprintf 'ok\\tpkg\\t0.1s\\n'\n" });
    chmodSync(join(bin, "go"), 0o755);
    const dir = repo({ "gate:fast": "`go test ./...`" });
    const r = gate(dir, ["fast"], { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /no counts: the exit code decides/);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "whole"]);
  });
});

describe("gate runner: rows and keys", () => {
  test("gate runner: a placeholder row is missing", () => {
    const r = gate(repo({ "gate:full": "`<command>`" }), ["full"]);
    assert.equal(r.status, 3);
    assert.match(r.stdout + r.stderr, /AGENTS\.md › ## Commands › gate:full/);
  });

  test("gate runner: a none row is off", () => {
    const r = gate(repo({ "gate:full": "none" }), ["full"]);
    assert.equal(r.status, 3);
    assert.match(r.stdout + r.stderr, /the project turned gate:full off/);
  });

  test("gate runner: a bare name takes the gate row of that name, whatever its name", () => {
    const dir = repo({ "gate:unit": "`node --test a.test.mjs`" });
    for (const name of ["unit", "gate:unit"]) assert.equal(gate(dir, [name]).status, 0, name);
    assert.equal(gate(dir, ["nope"]).status, 3);
  });

  test("gate runner: a row that is not a test row is refused", () => {
    const r = gate(repo({ lint: "`node -e 1`" }), ["lint"]);
    assert.equal(r.status, 2);
    assert.match(r.stdout + r.stderr, /only gate:\* and test rows/);
  });

  test("gate runner: a cd step sets the folder of the next steps", () => {
    const dir = repo({ "gate:fast": spans("cd sub", "node --test") }, { "sub/s.test.mjs": PASS });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const keys = Object.keys(recordOf(dir).runs);
    const hook = repo({ "gate:fast": spans("cd sub", "node --test") }, { "sub/s.test.mjs": PASS });
    recordTestRun(hook, "cd sub && node --test", "ℹ pass 1\nℹ fail 0\n", { exit: "ok" });
    const rel = (d, list) => list.map((k) => k.slice(d.length));
    assert.deepEqual(rel(dir, keys), rel(hook, Object.keys(recordOf(hook).runs)));
    assert.match(keys[0], /\/sub\|node --test$/);
    assert.equal(gate(repo({ "gate:fast": spans("cd $X", "node --test") }), ["fast"]).status, 2);
  });

  test("gate runner: --repo runs the row of a workspace repository", () => {
    const ws = scratch("gate-ws-");
    for (const name of ["api", "web"]) {
      const sub = join(ws, name);
      mkdirSync(sub);
      git(sub, "init", "-q", "-b", "main");
      for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(sub, "config", k, v);
      write(sub, { "AGENTS.md": agents({ "gate:fast": "`node --test a.test.mjs`" }), "a.test.mjs": PASS });
      git(sub, "add", "-A");
      git(sub, "commit", "-qm", "base");
    }
    write(ws, { "AGENTS.md": "# ws\n\n## Repositories\n\n| Name | Path |\n| --- | --- |\n| api | api |\n| web | web |\n" });
    const r = gate(ws, ["fast", "--repo", "web"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(answer(join(ws, "web")).state, "green");
    assert.equal(recordOf(join(ws, "api")), null);
    const bad = gate(ws, ["fast", "--repo", "nope"]);
    assert.equal(bad.status, 2);
    assert.match(bad.stdout + bad.stderr, /api, web/);
  });

  test("gate runner: a limit above the largest timer is refused", () => {
    const dir = repo({ "gate:fast": "`node --test a.test.mjs`" });
    const r = gate(dir, ["fast", "--timeout", "40000"]);
    assert.equal(r.status, 2);
    assert.match(r.stdout + r.stderr, /at most 35791 min/);
    assert.equal(gate(dir, ["fast", "--timeout", "35000"]).status, 0);
  });

  test("gate runner: a run that stopped at the 10-minute limit needs --timeout", () => {
    const stopped = (limitMin) => {
      const dir = repo({ "gate:full": "`node --test a.test.mjs`" });
      write(join(dir, ".git", "shark-health", "gate", "gate-full-20261204T000000"), { "run.json": JSON.stringify({ key: "gate:full", ms: 599000, limitMin, result: "timeout", steps: [] }) });
      return gate(dir, ["full"]);
    };
    const refused = stopped(10);
    assert.equal(refused.status, 2);
    assert.match(refused.stdout + refused.stderr, /stopped at its limit of 10 min/);
    assert.equal(stopped(0.02).status, 0);
  });

  test("gate runner: a gate that took over 10 min needs --timeout", () => {
    const dir = repo({ "gate:full": "`node --test a.test.mjs`" });
    const old = join(dir, ".git", "shark-health", "gate", "gate-full-20261204T000000");
    write(old, { "run.json": JSON.stringify({ key: "gate:full", at: "2026-12-04T00:00:00Z", ms: 900000, result: "passed", steps: [] }) });
    const refused = gate(dir, ["full"]);
    assert.equal(refused.status, 2);
    assert.match(refused.stdout + refused.stderr, /last run took 15 min/);
    assert.match(refused.stdout + refused.stderr, /owner's OK/);
    assert.equal(answer(dir).state, "stale");
    assert.equal(gate(dir, ["full", "--timeout", "20"]).status, 0);
  });
});

describe("gate runner: logs, output and the summary", () => {
  test("gate runner: --json gives the typed result", () => {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test fail.test.mjs", "node --test b.test.mjs") });
    const r = gate(dir, ["fast", "--json"]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim().split("\n").length, 1);
    const { code, gate: result } = json(r);
    assert.deepEqual([code, result.key, result.result, result.steps[2].status, result.tests.state], [1, "gate:fast", "failed", "not run", "red"]);
    assert.deepEqual(result.steps.map((s) => s.status), ["ok", "failed", "not run"]);
  });

  test("gate runner: the summary text does not read as a test result", () => {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test fail.test.mjs", "node --test b.test.mjs") });
    const { stdout } = gate(dir, ["fast"]);
    assert.match(stdout, /^shark gate gate:fast: failed\. Step 2 of 3 failed\.$/m);
    assert.match(stdout, /^ {2}failing: /m);
    const [run] = readTestSteps("node --test x.mjs", stdout, [], "/", "ok");
    assert.deepEqual([run.passed, run.failed, run.failing], [null, null, false]);
  });

  test("gate runner: run.json and --json keep the machine load at the start and the end of the run", () => {
    const dir = repo({ "gate:fast": TWO_GREEN });
    const { gate: result } = json(gate(dir, ["fast", "--json"]));
    const [folder] = gateDirs(dir);
    const { load } = JSON.parse(readFileSync(join(dir, ".git", "shark-health", "gate", folder, "run.json"), "utf8"));
    assert.deepEqual(result.load, load);
    for (const at of [load.start, load.end]) {
      assert.deepEqual(Object.keys(at).sort(), ["cpus", "freeMb", "load1", "totalMb"]);
      assert.ok(Object.values(at).every((n) => Number.isFinite(n) && n >= 0), JSON.stringify(at));
      assert.ok(at.cpus >= 1 && at.totalMb >= at.freeMb);
    }
  });

  test("gate runner: the load note warns only when the load before the run is above the CPU count", () => {
    const at = (load1, cpus = 16) => ({ load1, cpus, freeMb: 1000, totalMb: 32000 });
    assert.equal(loadNote({ start: at(96), end: at(20) }), "  load: 96.0 on 16 CPUs before the run. A timeout or a slow test in this run can come from the load, not from the code.");
    assert.equal(loadNote({ start: at(17.25), end: at(4) }), "  load: 17.3 on 16 CPUs before the run. A timeout or a slow test in this run can come from the load, not from the code.");
    assert.equal(loadNote({ start: at(4), end: at(22) }), null);
    assert.equal(loadNote({ start: at(16), end: at(15) }), null);
    assert.equal(loadNote({ start: at(0, 8), end: at(0, 8) }), null);
  });

  test("gate runner: 5 MiB output goes to the log, not to memory or stdout", () => {
    const big = 'process.stdout.write(`${"x".repeat(99)}\\n`.repeat(52429));\nprocess.stdout.write("# pass 3\\n# fail 0\\n");\n';
    const dir = repo({ "gate:fast": "`node big.mjs`" }, { "big.mjs": big });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout.slice(0, 500));
    assert.ok(r.stdout.length < 4096);
    const [folder] = gateDirs(dir);
    assert.ok(statSync(join(dir, ".git", "shark-health", "gate", folder, "step-1.log")).size >= 5 * 1024 * 1024);
    assert.match(r.stdout, /3 passed, 0 failed/);
  });

  test("gate runner: keeps the last 10 logs of a key", () => {
    const dir = repo({ "gate:fast": "`node --test a.test.mjs`" });
    for (let i = 0; i < 11; i++) assert.equal(gate(dir, ["fast"]).status, 0);
    assert.equal(gateDirs(dir).length, 10);
  });

  test("gate runner: outside git nothing is recorded", () => {
    const dir = repo({ "gate:fast": "`node --test a.test.mjs`" }, {}, { init: false });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /nothing is recorded outside git/);
    assert.match(r.stdout, new RegExp(`log: ${tmpdir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/shark-gate-[0-9a-f]{12}/`));
    const folder = /log: (\S+?)\/gate-fast-/.exec(r.stdout)?.[1];
    if (folder) dirs.push(folder);
  });

  test("gate runner: the tool folders come after the project PATH", () => {
    const data = scratch("gate-tools-");
    const project = scratch("gate-project-bin-");
    write(data, { "venv/bin/python": "#!/bin/sh\necho shark\n" });
    write(project, { python: "#!/bin/sh\necho project\n" });
    chmodSync(join(data, "venv/bin/python"), 0o755);
    chmodSync(join(project, "python"), 0o755);
    const dir = repo({ "gate:fast": "`python run`" });
    const r = gate(dir, ["fast"], { CLAUDE_PLUGIN_DATA: data, PATH: `${project}:${process.env.PATH}` });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [folder] = gateDirs(dir);
    assert.equal(readFileSync(join(dir, ".git", "shark-health", "gate", folder, "step-1.log"), "utf8").trim(), "project");
  });
});

/** Runs a gate whose step 2 sleeps, with a longer limit on each try until step 2 starts before the limit: a busy machine can use a short limit up in step 1. */
function cutInStep2(files = {}) {
  for (const minutes of ["0.05", "0.2", "0.8"]) {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node sleeper.mjs") }, files);
    const r = gate(dir, ["fast", "--timeout", minutes]);
    if (existsSync(join(dir, "pid"))) return { dir, r };
  }
  throw new Error("step 2 did not start in 48 s");
}

describe("gate runner: guards", () => {
  test("gate runner: a step that ran while the code changed is not recorded", () => {
    const dir = repo({ "gate:fast": "`node edit.mjs`" }, { "edit.mjs": 'import { writeFileSync } from "node:fs";\nwriteFileSync("x.mjs", "export const x = 1;\\n");\n' });
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /not recorded: the source code changed during step 1/);
    assert.equal(recordOf(dir), null);
  });

  test("gate runner: a timeout ends the group and records nothing for the step", () => {
    const { dir, r } = cutInStep2();
    assert.equal(r.status, 124, r.stdout + r.stderr);
    assert.match(r.stdout, /owner's OK/);
    assert.match(r.stdout, /step 2: timed out after/);
    assert.equal(isAlive(Number(readFileSync(join(dir, "pid"), "utf8"))), false);
    assert.deepEqual(Object.keys(recordOf(dir).runs).map((k) => k.split("|")[1]), ["node --test a.test.mjs"]);
  });

  test("gate runner: SIGINT keeps the ended steps and drops the cut step", async () => {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test sleeper.test.mjs") });
    const child = spawn("node", [HEALTH, "gate", "fast"], { cwd: dir, env: envOf(), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const closed = new Promise((resolve) => child.on("close", (code) => resolve(code)));
    for (let i = 0; i < 200 && !existsSync(join(dir, "started")); i++) await new Promise((r) => setTimeout(r, 100));
    child.kill("SIGINT");
    assert.equal(await closed, 130, out);
    assert.match(out, /step 2: stopped by the user/);
    assert.equal(isAlive(Number(readFileSync(join(dir, "pid"), "utf8"))), false);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "partial"]);
  });
});

describe("gate runner: the record agrees with the other readers", () => {
  test("gate runner: a green run answers the staged question when the staged code is the working code", () => {
    const dir = repo({ "gate:fast": TWO_GREEN });
    assert.equal(gate(dir, ["fast"]).status, 0);
    const staged = testAnswer(loadProject(dir), "staged");
    assert.deepEqual([staged.state, staged.isPart], ["green", false]);
  });

  test("gate runner: a red gate run on the same code as a green staged run is red", () => {
    const dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test fail.test.mjs") });
    const project = loadProject(dir);
    const command = "node --test a.test.mjs && node --test fail.test.mjs";
    recordStagedRun(project, { code: stagedFingerprint(project), command, output: "ℹ pass 2\nℹ fail 0\n", exit: 0, dir });
    assert.equal(answer(dir).state, "green");
    assert.equal(gate(dir, ["fast"]).status, 1);
    assert.equal(answer(dir).state, "red");
  });
});

describe("gate runner: a cut later step", () => {
  test("gate runner: a test step that times out after green test steps leaves the row partial", () => {
    let dir;
    let r;
    for (const minutes of ["0.05", "0.2", "0.8"]) {
      dir = repo({ "gate:fast": spans("node --test a.test.mjs", "node --test sleeper.test.mjs") });
      r = gate(dir, ["fast", "--timeout", minutes]);
      if (existsSync(join(dir, "pid"))) break;
    }
    assert.equal(r.status, 124, r.stdout + r.stderr);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "partial"]);
  });
});

const RAN_A = 'import { appendFileSync } from "node:fs";\nappendFileSync("ran-a", "x");\n';
const NEEDS_M2 = 'import { existsSync } from "node:fs";\nimport { test } from "node:test";\ntest("m2", () => { if (!existsSync("m2")) throw new Error("no m2"); });\n';
const CACHE_FILES = { "a.test.mjs": PASS + RAN_A, "c.test.mjs": NEEDS_M2, ".gitignore": `${MARKERS}ran-a\n` };
const ranA = (dir) => (existsSync(join(dir, "ran-a")) ? readFileSync(join(dir, "ran-a"), "utf8").length : 0);
const recordedAt = (dir) => Object.values(recordOf(dir).runs).map((run) => run.at);

describe("gate runner: the cache of green test steps (D-20261216-c596)", () => {
  test("gate runner: a green test step on the same code and command is cached, with no new record", () => {
    const dir = repo({ "gate:fast": TWO_GREEN }, CACHE_FILES);
    assert.equal(gate(dir, ["fast"]).status, 0);
    const before = recordedAt(dir);
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}step 1: cached \(green on [0-9a-f]{8} at \S+\): node --test a\.test\.mjs$/m);
    assert.match(r.stdout, /^ {2}step 2: cached \(/m);
    assert.equal(ranA(dir), 1);
    assert.deepEqual(recordedAt(dir), before);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "whole"]);
    assert.deepEqual(json(gate(dir, ["fast", "--json"])).gate.steps.map((s) => s.cached), [true, true]);
  });

  test("gate runner: --no-cache runs the step again", () => {
    const dir = repo({ "gate:fast": TWO_GREEN }, CACHE_FILES);
    gate(dir, ["fast"]);
    const r = gate(dir, ["fast", "--no-cache"]);
    assert.doesNotMatch(r.stdout, /cached/);
    assert.equal(ranA(dir), 2);
  });

  test("gate runner: a change of the code, or of the tool version, is no cache hit", () => {
    const dir = repo({ "gate:fast": TWO_GREEN }, CACHE_FILES);
    gate(dir, ["fast"]);
    write(dir, { "b.test.mjs": `${PASS}// edit\n` });
    const r = gate(dir, ["fast"]);
    assert.doesNotMatch(r.stdout, /cached/);
    assert.equal(ranA(dir), 2);
    const [folder] = gateDirs(dir).slice(-1);
    const runFile = join(dir, ".git", "shark-health", "gate", folder, "run.json");
    const run = JSON.parse(readFileSync(runFile, "utf8"));
    writeFileSync(runFile, JSON.stringify({ ...run, steps: run.steps.map((s) => ({ ...s, tool: "node v0.0.1" })) }));
    assert.doesNotMatch(gate(dir, ["fast"]).stdout, /cached/);
    assert.equal(ranA(dir), 3);
  });

  test("gate runner: a red earlier run is never a cache hit", () => {
    const dir = repo({ "gate:fast": spans("node --test c.test.mjs") }, CACHE_FILES);
    assert.equal(gate(dir, ["fast"]).status, 1);
    const r = gate(dir, ["fast"]);
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout, /cached/);
  });

  test("gate runner: a step that is no test run is not cached", () => {
    const dir = repo({ "gate:fast": spans('node -e "process.exit(0)"', "node --test a.test.mjs") }, CACHE_FILES);
    gate(dir, ["fast"]);
    const r = gate(dir, ["fast"]);
    assert.match(r.stdout, /step 1: ok/);
    assert.match(r.stdout, /step 2: cached/);
  });
});

describe("gate runner: --from resumes a row (D-20261216-5da2)", () => {
  const ROW = { "gate:fast": spans("node --test a.test.mjs", "node --test c.test.mjs") };

  test("gate runner: --from needs a whole number of 1 or more, and a step of the row", () => {
    const dir = repo(ROW, CACHE_FILES);
    for (const bad of ["0", "x", "1.5"]) assert.equal(gate(dir, ["fast", "--from", bad]).status, 2);
    assert.equal(gate(dir, ["fast", "--from"]).status, 2);
    const r = gate(dir, ["fast", "--from", "3"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--from 3: the row has 2 steps/);
  });

  test("gate runner: --from is refused when no earlier run of the key has the same code", () => {
    const dir = repo(ROW, CACHE_FILES);
    const none = gate(dir, ["fast", "--from", "2"]);
    assert.equal(none.status, 2);
    assert.match(none.stderr, /no earlier run of gate:fast/);
    gate(dir, ["fast"]);
    write(dir, { "a.test.mjs": `${PASS}// edit\n` });
    const changed = gate(dir, ["fast", "--from", "2"]);
    assert.equal(changed.status, 2);
    assert.match(changed.stderr, /the code changed since the last run/);
    assert.equal(ranA(dir), 1);
  });

  test("gate runner: --from does not run the steps before it, and the row is whole when the rest is green", () => {
    const dir = repo(ROW, CACHE_FILES);
    assert.equal(gate(dir, ["fast"]).status, 1);
    write(dir, { m2: "" });
    const r = gate(dir, ["fast", "--from", "2"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}step 1: skipped \(--from 2\): node --test a\.test\.mjs$/m);
    assert.equal(ranA(dir), 1);
    assert.deepEqual([answer(dir).state, answer(dir).coverage], ["green", "whole"]);
  });

  test("gate runner: after a --from run the row is partial when an earlier step has no green run on the code", () => {
    const dir = repo(ROW, CACHE_FILES);
    write(dir, { m2: "" });
    const first = gate(dir, ["fast", "--keep-going", "--timeout", "5"]);
    assert.equal(first.status, 0);
    const code = JSON.parse(readFileSync(join(recordedFolder(dir), "run.json"), "utf8")).code;
    assert.match(code, /\S/);
    rmSync(join(dir, ".git", "shark-health", "tests.json"));
    const r = gate(dir, ["fast", "--from", "2"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(answer(dir).coverage, "partial");
  });
});

function recordedFolder(dir) {
  const [last] = gateDirs(dir).slice(-1);
  return join(dir, ".git", "shark-health", "gate", last);
}
