import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { SCRIPT, SAST, LIZ, dirs, agents, NO_BREAKS, rows, ARCH_OK, repo, write, SAFE, UNSAFE, branches, dimOf, withCrash } from "./health.fixture.mjs";
import { cmdGrade, loadProject, main, runRow, startGrade } from "./health.mjs";

// Seen 2026-11-29: the pane showed A+ while a new uncommitted function had ccn 53; `grade --force` gave C. The cache
// was keyed on HEAD alone, so uncommitted edits kept an old grade for up to grade.max_age_min (owner decision
// D-20261129-5a76: key it on HEAD plus the working tree).
describe("the grade cache and the working tree", () => {
  test("an uncommitted edit grades again; no change reuses the cache", () => {
    const dir = repo({ "src/q.py": SAFE, ...ARCH_OK });
    assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "A+");
    assert.equal(main(["grade"], dir).grade.cached, true);
    write(dir, { "src/q.py": branches("mine", 30) });
    const edited = main(["grade"], dir).grade;
    assert.notEqual(edited.cached, true);
    assert.equal(edited.overall.grade, main(["grade", "--force"], dir).grade.overall.grade);
    assert.ok(edited.overall.cappedBy.includes("1 function over ccn.block"));
    assert.equal(main(["grade"], dir).grade.cached, true);
  });

  test("a new untracked source file grades again", () => {
    const dir = repo({ "src/q.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], dir);
    write(dir, { "src/new.py": branches("fresh", 30) });
    assert.notEqual(main(["grade"], dir).grade.cached, true);
  });
});

// Seen 2026-11-30: one session saw the tools as missing, and that grade stayed in the cache after they were back.
describe("a grade with a failed check", () => {
  test("is not cached: the next read scans again, without --force", () => {
    const dir = repo({ "src/q.py": SAFE, ...ARCH_OK });
    const bad = withCrash(() => main(["grade"], dir).grade);
    assert.equal(dimOf(bad, "security").grade, null);
    const good = main(["grade"], dir).grade;
    assert.notEqual(good.cached, true);
    assert.equal(good.overall.grade, "A+");
  });

  test("a forced scan that fails also drops the older good grade", () => {
    const row = `| \`analyze:full\` | \`node ${SAST} src/q.py\` and \`node ${LIZ} src/q.py\` | |\n`;
    const dir = repo({ "src/q.py": SAFE, ...rows(row) });
    assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "A+");
    withCrash(() => {
      assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "C");
      const again = main(["grade"], dir).grade;
      assert.notEqual(again.cached, true);
    });
  });

  for (const [key, arg] of [["analyze:file", "{file}"], ["analyze:full", "src/q.py"]]) {
    test(`one failed analyzer of ${key}: its dimension is not performed, never "no findings"`, () => {
      const dir = repo({ "src/q.py": SAFE, ...rows(`| \`${key}\` | \`node ${SAST} ${arg}\` and \`node ${LIZ} ${arg}\` | |\n`) });
      const g = withCrash(() => main(["grade", "--force"], dir).grade);
      assert.equal(dimOf(g, "security").grade, null);
      assert.match(dimOf(g, "security").reason, /exit 5/);
      assert.equal(dimOf(g, "quality").grade, "A+");
      assert.equal(g.overall.grade, "C");
      assert.deepEqual(g.overall.notPerformed, ["security"]);
      assert.ok(g.notVerified.length > 0);
    });
  }

  test("an arch:check with one failed command is not performed", () => {
    const arch = rows()["AGENTS.local.md"].replace("` | |", "` and `no-such-tool` | |");
    const dir = repo({ "src/q.py": SAFE, "AGENTS.local.md": arch });
    const g = main(["grade", "--force"], dir).grade;
    assert.equal(dimOf(g, "architecture").grade, null);
    assert.match(dimOf(g, "architecture").reason, /not installed/);
  });
});

// Found 2026-12-01 (review F4): without a complexity command the functions were an empty list, so quality counted as
// performed and the overall grade was A+.
describe("a row that has no command for a dimension (D-20261130-e1c0)", () => {
  const LIZARD = `1,1,5,0,1,"f@1-1@a.py","a.py","f","f( )",1,1`;
  const graded = (key, cells) => {
    const dir = repo({ "a.py": SAFE, "sec.sh": `${NO_BREAKS}\n`, "lizard.sh": "cat lizard.csv\n", "lizard.csv": `${LIZARD}\n`, "empty-lizard.sh": "true\n", ...rows(`| \`${key}\` | ${cells} | |\n`) });
    return main(["grade", "--force"], dir).grade;
  };

  for (const key of ["analyze:full", "analyze:file"]) {
    test(`${key} without a complexity command: quality is not performed`, () => {
      const g = graded(key, "`sh sec.sh`");
      assert.equal(dimOf(g, "quality").score, null);
      assert.match(dimOf(g, "quality").reason, /complexity command/);
      assert.deepEqual([g.overall.grade, g.overall.notPerformed], ["C", ["quality"]]);
    });
  }

  test("a row with only Lizard in a project without a tracked source file: security is not performed", () => {
    const dir = repo({ "lizard.sh": "cat lizard.csv\n", "lizard.csv": `${LIZARD}\n`, ...rows("| `analyze:full` | `sh lizard.sh` | |\n") });
    write(dir, { "a.py": UNSAFE });
    const g = main(["grade", "--force"], dir).grade;
    assert.deepEqual([dimOf(g, "security").score, g.overall.grade, g.overall.notPerformed], [null, "C", ["security"]]);
  });

  test("a complexity command that ran and found no functions is performed", () => {
    const g = graded("analyze:full", "`sh sec.sh` and `sh empty-lizard.sh`");
    assert.equal(dimOf(g, "quality").reason, "no functions found");
    assert.equal(g.overall.grade, "A+");
  });

  test("both commands: no cap", () => {
    assert.equal(graded("analyze:full", "`sh sec.sh` and `sh lizard.sh`").overall.grade, "A+");
  });
});

// Owner decision D-20261130-fe1a: the known-issues check scans the code, so it runs in every repository.
describe("the known-issues scan", () => {
  const issues = (dir) => dimOf(main(["grade", "--force"], dir).grade, "known issues");
  const py = (word, rest = "") => `# ${word}${rest}\n`;

  test("counts FIXME, HACK, XXX and BUG comments of tracked and new source files; TODO is listed", () => {
    const dir = repo({ "a.py": `${py("FIXME", ": one")}x = 1  ${py("HACK", "(me): two")}${py("TODO", ": later")}`, "b.js": `/* ${"XXX"} three */\n// ${"BUG"} four\n`, "notes.md": py("FIXME", ": not source"), ...ARCH_OK });
    write(dir, { "new.py": py("FIXME", " five") });
    const d = issues(dir);
    assert.equal(d.score, 90);
    assert.equal(d.reason, "5 marked in code, 1 TODO not scored, no handoff file");
  });

  test("a word inside a string, a name or a sentence is not a marker", () => {
    const dir = repo({ "a.py": `m = "${py("FIXME", ': text"')}BUG = 1\n# the HACK list\n# BUGS: none\n`, ...ARCH_OK });
    assert.equal(issues(dir).score, 100);
  });

  test("a project without a handoff file is checked; a generated file does not count", () => {
    const dir = repo({ "a.py": SAFE, "gen.py": py("FIXME", ": x"), ".gitattributes": "gen.py linguist-generated=true\n", ...ARCH_OK });
    const g = main(["grade", "--force"], dir).grade;
    assert.equal(dimOf(g, "known issues").reason, "none in 1 file, no handoff file");
    assert.equal(g.overall.grade, "A+");
  });

  test("outside a git repository the check is not performed", () => {
    const dir = mkdtempSync(join(tmpdir(), "health-nogit-"));
    dirs.push(dir);
    write(dir, { "AGENTS.md": agents(), "a.py": SAFE });
    assert.equal(issues(dir).grade, null);
  });

  test("grade.marker sets the points", () => {
    const dir = repo({ "a.py": py("FIXME", ": x"), ...ARCH_OK }, { budgets: "## Quality budgets\n\n| Key | Default | Meaning |\n| --- | --- | --- |\n| `grade.marker` | 10 | x |\n" });
    assert.equal(issues(dir).score, 90);
  });
});

// Round 2 lane 3 FYI1, row H1: git quotes a non-ASCII name in a list without -z.
describe("H1: a file name that git quotes", () => {
  test("the review lists it, tracked and new", () => {
    const dir = repo({ "src/café.py": SAFE });
    write(dir, { "src/café.py": `${SAFE}# edited\n`, "src/é new.py": UNSAFE });
    const r = main(["review", "--base", "HEAD"], dir);
    assert.deepEqual([...r.files].sort(), ["src/café.py", "src/é new.py"]);
    assert.equal(r.findings[0]?.file, "src/é new.py");
  });
  test("the baseline holds its findings", () => {
    const dir = repo({ "src/café.py": UNSAFE });
    main(["baseline", "record"], dir);
    assert.match(readFileSync(join(dir, ".shark", "health-baseline.json"), "utf8"), /src\/café\.py/);
  });
  test("the known-issues scan reads it, tracked and new", () => {
    const marker = `# ${"FIXME"}: x\n`;
    const dir = repo({ "src/café.py": marker, ...ARCH_OK });
    write(dir, { "é.py": marker });
    assert.match(dimOf(main(["grade", "--force"], dir).grade, "known issues").reason, /^2 marked in code/);
  });
});

// Seen 2026-11-30: the key held HEAD and the working tree only, so a changed row in a file that git ignores kept an
// old A+ after the architecture check was broken.
describe("the grade cache and the files that git ignores", () => {
  const IGNORED = ".shark/local/\nHANDOFF.md\n.shark/health-baseline.json\nlocal-rules.yaml\n";
  const local = (arch, more = "") => ({ ".shark/local/AGENTS.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`arch:check\` | \`${arch}\` | |\n${more}` });
  const graded = () => {
    const dir = repo({ "src/q.py": SAFE, ".gitignore": IGNORED });
    write(dir, local(NO_BREAKS));
    assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "A+");
    assert.equal(main(["grade"], dir).grade.cached, true);
    return dir;
  };

  test("a changed row grades again", () => {
    const dir = graded();
    write(dir, local("no-such-tool"));
    assert.deepEqual(main(["grade"], dir).grade.overall.notPerformed, ["architecture"]);
  });

  test("a changed budget grades again", () => {
    const dir = graded();
    write(dir, local(NO_BREAKS, "\n## Quality budgets\n\n| Key | Default | Meaning |\n| --- | --- | --- |\n| `nloc.warn` | 1 | x |\n"));
    assert.notEqual(main(["grade"], dir).grade.cached, true);
  });

  test("a changed handoff Queue, accepted finding or rule file that a row names grades again", () => {
    const dir = graded();
    write(dir, { "HANDOFF.md": "# H\n\n## Queue\n\n- a\n" });
    assert.notEqual(main(["grade"], dir).grade.cached, true);
    write(dir, { ".shark/health-baseline.json": '{"version":1,"files":{},"allow":[{"id":"x"}]}' });
    assert.notEqual(main(["grade"], dir).grade.cached, true);
    write(dir, { "local-rules.yaml": "rules: []\n", ...local(`${NO_BREAKS}; test -f local-rules.yaml`) });
    main(["grade"], dir);
    assert.equal(main(["grade"], dir).grade.cached, true);
    write(dir, { "local-rules.yaml": "rules: [longer]\n" });
    assert.notEqual(main(["grade"], dir).grade.cached, true);
  });
});

describe("grade --cached", () => {
  test("never scans: the last grade, marked stale when its inputs changed", () => {
    const dir = repo({ "src/q.py": SAFE, ...ARCH_OK });
    assert.equal(main(["grade", "--cached"], dir).grade, null, "no grade yet");
    main(["grade", "--force"], dir);
    assert.equal(main(["grade", "--cached"], dir).grade.stale, false);
    write(dir, { "src/q.py": UNSAFE });
    const g = main(["grade", "--cached"], dir).grade;
    assert.deepEqual([g.stale, g.overall.grade], [true, "A+"]);
    assert.notEqual(main(["grade"], dir).grade.overall.grade, "A+");
    assert.equal(main(["grade", "--cached"], dir).grade.stale, false);
  });
});

// D-20261130-ec07: at a hand-over the kit grades in the background, so the pane does not show a stale grade for an hour.
describe("startGrade", () => {
  const graded = (files = {}) => {
    const dir = repo({ "src/q.py": SAFE, ...ARCH_OK, ...files });
    main(["grade", "--force"], dir);
    write(dir, { "src/q.py": UNSAFE });
    return dir;
  };
  const started = [];
  const fake = (pid) => (project) => { started.push(project.root); return pid; };
  const run = (dir, pid = process.pid) => startGrade(loadProject(dir), fake(pid)).started;
  const running = (dir) => main(["grade", "--cached"], dir).grade.running === true;

  test("a stale grade: one run, and the last grade says that it is running", () => {
    const dir = graded();
    assert.equal(running(dir), false);
    assert.equal(run(dir), true);
    assert.equal(running(dir), true);
    assert.equal(run(dir), false, "a second stop during the run starts none");
  });
  test("the run of a process that ended does not block the next one", () => {
    const dir = graded();
    assert.equal(run(dir, spawnSync("true").pid), true);
    assert.equal(running(dir), false);
    assert.equal(run(dir), true);
  });
  test("nothing to do: no grade yet, the grade is not stale, hook.grade off, no pid", () => {
    assert.equal(run(repo({ "src/q.py": SAFE })), false, "nobody asked for a grade here");
    const same = repo({ "src/q.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], same);
    assert.equal(run(same), false);
    const off = graded({ "AGENTS.local.md": "## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| `hook.grade` | `off` |\n" });
    assert.equal(run(off), false);
    const failed = graded();
    assert.equal(startGrade(loadProject(failed), () => undefined).started, false, "the process did not start");
    assert.equal(running(failed), false);
  });
  // Found 2026-12-01 (review F7, decision 4ab5): a second grade started after 10 minutes while the first one lived, and a
  // grade that ended removed the run file of another.
  const runFile = (dir) => join(dir, ".git/shark-health/grade-run.json");
  const recordRun = (dir, pid, minutesAgo) => writeFileSync(runFile(dir), JSON.stringify({ pid, at: Date.now() - minutesAgo * 60_000 }));
  test("the live process of a grade blocks the next one until the total limit; after it, the pid can be another process", () => {
    const dir = graded();
    recordRun(dir, process.ppid, 11);
    assert.equal(run(dir), false);
    recordRun(dir, process.ppid, 22);
    assert.equal(run(dir), true);
  });
  test("a grade keeps the run file of another live grade, and removes its own", () => {
    const dir = graded();
    recordRun(dir, process.ppid, 1);
    const other = readFileSync(runFile(dir), "utf8");
    main(["grade", "--force"], dir);
    assert.equal(readFileSync(runFile(dir), "utf8"), other);
    recordRun(dir, spawnSync("true").pid, 1);
    main(["grade", "--force"], dir);
    assert.equal(existsSync(runFile(dir)), false);
  });
  test("a run file that another grade writes during this one stays", () => {
    const later = { pid: process.ppid, at: 1 };
    const dir = graded({ "arch.sh": `printf '%s' '${JSON.stringify(later)}' > .git/shark-health/grade-run.json\n${NO_BREAKS}\n`, "AGENTS.local.md": rows()["AGENTS.local.md"].replace(NO_BREAKS, "sh arch.sh") });
    assert.deepEqual(JSON.parse(readFileSync(runFile(dir), "utf8")), later);
  });
  test("one limit for all checks of a grade: a check after it is not performed, and none runs for a full row limit each", () => {
    const slow = rows(`| \`analyze:full\` | \`sleep 48\` | |\n`)["AGENTS.local.md"].replace(NO_BREAKS, "sleep 48");
    const dir = repo({ "a.py": SAFE, "AGENTS.local.md": slow });
    const t0 = Date.now();
    const g = cmdGrade(loadProject(dir), { force: true, limitMs: 1500 }).grade;
    assert.ok(Date.now() - t0 < 30_000, "one limit, not one for each row");
    assert.equal(g.overall, null);
    assert.ok(g.notVerified.every((x) => /timed out/.test(x)) && g.notVerified.length === 2, g.notVerified.join());
    assert.equal(existsSync(runFile(dir)), false);
  });

  test("the real run writes a grade of the code as it is now", async () => {
    const dir = graded();
    assert.equal(startGrade(loadProject(dir)).started, true);
    const end = Date.now() + 30000;
    while (main(["grade", "--cached"], dir).grade?.stale !== false && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
    const g = main(["grade", "--cached"], dir).grade;
    assert.equal(g.stale, false);
    assert.notEqual(g.overall.grade, "A+");
  });
});

// A full grade took 29 s: Opengrep 10.5 s and Lizard 9.5 s, one after the other. Both only read the code.
describe("a row of analyzers", () => {
  const tools = () => {
    const dir = mkdtempSync(join(tmpdir(), "health-tools-"));
    dirs.push(dir);
    const csv = `1,1,1,0,1,"f@1-1@a.py","a.py","f","f()",1,1`;
    const wait = `for i in $(seq 1 30); do [ -f "$PWD/started" ] && break; sleep 0.1; done`;
    write(dir, {
      lizard: `#!/bin/sh\n[ "$1" = wait ] && { ${wait}; [ -f "$PWD/started" ] || exit 9; }\necho '${csv}'\n`,
      opengrep: `#!/bin/sh\ntouch "$PWD/started"\necho '{"version":"2.1.0","runs":[]}'\n`,
      other: `#!/bin/sh\n[ "$1" = make ] && touch "$PWD/started"; [ "$1" = need ] && { [ -f "$PWD/started" ] || exit 9; }\necho '{"version":"2.1.0","runs":[]}'\n`,
    });
    for (const name of ["lizard", "opengrep", "other"]) execFileSync("chmod", ["+x", join(dir, name)]);
    return { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } };
  };

  test("Opengrep and Lizard run at the same time", () => {
    const r = runRow(["lizard wait", "opengrep scan"], {}, tools());
    assert.deepEqual(r.errors, []);
  });

  test("another command runs in order: it can make the input of the next one", () => {
    const r = runRow(["other make", "other need", "lizard wait"], {}, tools());
    assert.deepEqual(r.errors, []);
    assert.match(runRow(["other need", "other make"], {}, tools()).errors[0], /exit 9/);
  });

  test("one of two fails: its error, and the log of the other", () => {
    const r = runRow(["lizard wait", "opengrep-missing scan", "opengrep scan"], {}, tools());
    assert.equal(r.errors.length, 2);
    assert.equal(r.failed, false);
    assert.deepEqual(r.failedCmds, ["lizard wait", "opengrep-missing scan"]);
  });
});

// Found 2026-12-01 (review F7): only the shell of a row was killed, and its analyzers ran on.
describe("the processes of a row", { skip: process.platform === "win32" }, () => {
  const isAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (check, ms) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return check();
  };
  const ANALYZER = "sh -c 'sleep 47 & echo $! > child.tmp; mv child.tmp child; wait'";
  const childOf =(dir) => Number(readFileSync(join(dir, "child"), "utf8"));

  test("a row that times out ends its analyzers and their children", async () => {
    const dir = mkdtempSync(join(tmpdir(), "health-kill-"));
    dirs.push(dir);
    const r = runRow([ANALYZER], {}, { cwd: dir, timeoutMs: 3000 });
    assert.match(r.errors[0], /timed out/);
    assert.ok(await until(() => !isAlive(childOf(dir)), 5000));
  });

  test("a killed health.mjs leaves no analyzer behind", async () => {
    const dir = repo({ "a.py": SAFE, "slow.sh": `${ANALYZER}\n`, ...rows("| `analyze:full` | `sh slow.sh` | |\n") });
    const grade = spawn(process.execPath, [SCRIPT, "grade", "--force"], { cwd: dir, stdio: "ignore" });
    assert.ok(await until(() => existsSync(join(dir, "child")), 30_000), "the analyzer runs");
    grade.kill("SIGKILL");
    assert.ok(await until(() => !isAlive(childOf(dir)), 15_000));
  });
});

// Found 2026-11-30: a Lizard output that could not be read became an empty list, so quality said "no functions found".
test("a Lizard output that cannot be read is a failed check, never an empty one", () => {
  const dir = repo({ "a.py": SAFE, "bad.txt": "NLOC,CCN,token,PARAM,length,location\nbroken row\n", "lizard.sh": "cat bad.txt\n", ...rows("| `analyze:full` | `sh lizard.sh` | |\n") });
  const g = main(["grade", "--force"], dir).grade;
  assert.equal(dimOf(g, "quality").grade, null);
  assert.ok(g.notVerified.some((x) => /could not be read/.test(x)), g.notVerified.join());
});
