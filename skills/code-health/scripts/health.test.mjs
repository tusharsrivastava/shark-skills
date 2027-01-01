import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { SCRIPT, SAST, LIZ, DEPCRUISE, LINT_IMPORTS, dirs, git, agents, NO_BREAKS, rows, repo, write, SAFE, UNSAFE, LEGACY, branches, dimOf } from "./health.fixture.mjs";
import { DEFAULT_BUDGETS, delta, digest, functionKeys, generatedPaths, loadProject, main, projectOptedIn, readBudgets, readCommands, recordOperatorStart, recordTestRun, testState } from "./health.mjs";

// CI run 52978702243 (2026-12-31): the maintenance of a commit removed its lock file while the fixture copied the repository.
describe("the shared repository", () => {
  test("a commit starts no maintenance, so nothing changes the repository during a copy", () => {
    const dir = repo({ "a.py": SAFE });
    const run = spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_TRACE: "1" } });
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /maintenance run/);
  });
});

describe("AGENTS.md rows", () => {
  test("several code spans or && make several commands; placeholders and none are missing rows", () => {
    const cmds = readCommands(
      "## Commands\n\n| Key | Command |\n| --- | --- |\n| `analyze:file` | `lizard --csv {file}` and `opengrep scan {file}` |\n| `analyze:diff` | `a {base} && b {base}` |\n| `arch:check` | `<command>` |\n| `analyze:full` | none |\n",
    );
    assert.deepEqual(cmds["analyze:file"], ["lizard --csv {file}", "opengrep scan {file}"]);
    assert.deepEqual(cmds["analyze:diff"], ["a {base}", "b {base}"]);
    assert.equal(cmds["arch:check"], undefined);
    assert.equal(cmds["analyze:full"], undefined);
  });
  test("only the first table counts: the header row and an examples table below it are not project values", () => {
    const cmds = readCommands("## Commands\n\n| Key | Command |\n| --- | --- |\n| `analyze:file` | `<command>` or none |\n\nExamples:\n\n| Key | Python |\n| --- | --- |\n| `analyze:file` | `lizard {file}` |\n");
    assert.deepEqual(cmds, {});
  });
  test("quality budgets override the defaults", () => {
    const b = readBudgets("## Quality budgets\n\n| Key | Default | Meaning |\n| --- | --- | --- |\n| `ccn.warn` | 8 | x |\n| `hook.review` | `off` | y |\n| `hook.edit` | `async` | z |\n");
    assert.equal(b["ccn.warn"], 8);
    assert.equal(b["hook.review"], "off");
    assert.equal(b["hook.edit"], undefined, "the per-edit hook is gone: its key is not read");
    assert.equal(b["ccn.block"], 20);
  });
});

describe("local rows (AGENTS.local.md)", () => {
  const LOCAL = `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${SAST} {file}\` | local |\n\n## Quality budgets\n\n| Key | Default | Meaning |\n| --- | --- | --- |\n| \`ccn.warn\` | 7 | x |\n`;
  test("a local file alone opts the project in; its rows and budgets apply, the project file's text stays its own", () => {
    const dir = repo({ "src/q.py": SAFE }, { file: false });
    assert.equal(projectOptedIn(loadProject(dir)), false);
    write(dir, { "AGENTS.local.md": LOCAL });
    const p = loadProject(dir);
    assert.equal(projectOptedIn(p), true);
    assert.deepEqual(p.commands["analyze:file"], [`node ${SAST} {file}`]);
    assert.deepEqual(p.commands["gate:fast"], ["pytest"], "rows the local file does not name come from the project file");
    assert.equal(p.budgets["ccn.warn"], 7);
    assert.equal(p.budgets["ccn.block"], 20);
    assert.equal(p.localFile, "AGENTS.local.md");
    assert.doesNotMatch(p.text, /local \|/, "the project text is not mixed with the local file");
    write(dir, { "src/q.py": UNSAFE });
    assert.equal(main(["file", "src/q.py"], dir).code, 1, "the local row runs");
  });
  test("a local row wins over the project file's row with the same key; a project budget the local file leaves out stays", () => {
    const dir = repo({}, { budgets: "## Quality budgets\n\n| Key | Default | Meaning |\n| --- | --- | --- |\n| `nloc.warn` | 40 | x |\n" });
    write(dir, { "CLAUDE.local.md": LOCAL });
    const p = loadProject(dir);
    assert.deepEqual(p.commands["analyze:file"], [`node ${SAST} {file}`]);
    assert.equal(p.budgets["nloc.warn"], 40);
    assert.equal(p.budgets["ccn.warn"], 7);
    assert.equal(p.localFile, "CLAUDE.local.md");
  });
  // Owner, 2026-11-29: the machine-only files live in .shark/local/ (shark:init ignores it); the old names still work.
  test(".shark/local/AGENTS.md wins over the old names, which stay as fallbacks", () => {
    const dir = repo({});
    write(dir, { "AGENTS.local.md": LOCAL.replace("| 7 |", "| 8 |"), ".shark/local/AGENTS.md": LOCAL });
    const p = loadProject(dir);
    assert.equal(p.localFile, ".shark/local/AGENTS.md");
    assert.equal(p.budgets["ccn.warn"], 7);
  });
});

// T-20261210-d0ae: the file of this machine is not committed, so a linked worktree has no copy of it.
describe("local rows in a linked worktree", () => {
  const LOCAL = `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${SAST} {file}\` | local |\n`;
  const worktree = (main) => {
    const tree = join(dirname(main), `${main.split("/").at(-1)}-tree`);
    dirs.push(tree);
    git(main, "worktree", "add", "-q", "-b", "lane", tree);
    return tree;
  };
  test("a worktree with no local file reads the file of the main working tree", () => {
    const main = repo({ "src/q.py": SAFE }, { file: false });
    write(main, { ".shark/local/AGENTS.md": LOCAL });
    const p = loadProject(worktree(main));
    assert.equal(projectOptedIn(p), true);
    assert.deepEqual(p.commands["analyze:file"], [`node ${SAST} {file}`]);
    assert.equal(p.localFile, join(realpathSync(main), ".shark/local/AGENTS.md"));
  });
  test("a local file of the worktree wins; with no file in either tree nothing changes", () => {
    const main = repo({ "src/q.py": SAFE }, { file: false });
    write(main, { ".shark/local/AGENTS.md": LOCAL });
    const tree = worktree(main);
    write(tree, { "AGENTS.local.md": LOCAL.replace("local |", "own |") });
    assert.equal(loadProject(tree).localFile, "AGENTS.local.md");
    const bare = worktree(repo({ "src/r.py": SAFE }, { file: false }));
    assert.deepEqual([loadProject(bare).localFile, projectOptedIn(loadProject(bare))], [null, false]);
  });
});

describe("file: only new findings", () => {
  test("a clean edit prints nothing", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { "src/q.py": SAFE + "\n# note\n" });
    const r = main(["file", "src/q.py"], dir);
    assert.equal(r.code, 0);
    assert.equal(r.text, "");
  });
  test("a new SQL concatenation is reported with its fix hint and id", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { "src/q.py": UNSAFE });
    const r = main(["file", "src/q.py"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /^code-health: 1 new in src\/q.py \(budget: ccn 10\)/);
    assert.match(r.text, /1\. ERROR sec\/sql-string-concat {2}L2 {2}SQL text built/);
    assert.match(r.text, /Fix: use a bound parameter\./);
    assert.match(r.text, /id: [0-9a-f]{12}/);
    assert.match(r.text, /\+0 more\. Not verified: none\.$/);
  });
  test("a finding that was in the file at HEAD is old, also after the code moved", () => {
    const dir = repo({ "src/q.py": LEGACY + SAFE });
    write(dir, { "src/q.py": "import os\n\n\n" + LEGACY + SAFE });
    assert.equal(main(["file", "src/q.py"], dir).code, 0);
  });
  test("a new file is new: each finding counts", () => {
    const dir = repo({});
    write(dir, { "src/new.py": UNSAFE });
    assert.equal(main(["file", "src/new.py"], dir).code, 1);
  });
  test("the base result is cached inside .git, never in the working tree", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { "src/q.py": UNSAFE });
    main(["file", "src/q.py"], dir);
    assert.ok(existsSync(join(dir, ".git/shark-health/cache")));
    assert.ok(existsSync(join(dir, ".git/shark-health/last-health.sarif")));
    assert.equal(git(dir, "status", "--porcelain", "--untracked-files=all"), "M src/q.py");
  });
});

describe("file: complexity delta", () => {
  test("a new function over budget is reported", () => {
    const dir = repo({ "src/c.py": SAFE });
    write(dir, { "src/c.py": SAFE + branches("route", 12) });
    const r = main(["file", "src/c.py"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /WARN  cx\/ccn {2}L\d+ {2}`route` ccn 13 \(budget 10\)/);
  });
  test("an over-budget function that gets worse is reported with before and after", () => {
    const dir = repo({ "src/c.py": branches("route", 11) });
    write(dir, { "src/c.py": branches("route", 13) });
    assert.match(main(["file", "src/c.py"], dir).text, /`route` ccn 12 -> 14 \(budget 10\)/);
  });
  test("an over-budget function that did not get worse is silent; over the block level is an error", () => {
    const dir = repo({ "src/c.py": branches("route", 11) });
    write(dir, { "src/c.py": "# top\n" + branches("route", 11) });
    assert.equal(main(["file", "src/c.py"], dir).code, 0);
    write(dir, { "src/c.py": branches("route", 25) });
    assert.match(main(["file", "src/c.py"], dir).text, /ERROR cx\/ccn/);
  });
});

describe("file: anonymous functions", () => {
  // Lizard names each arrow function and function expression "(anonymous)". A key by name and position among the
  // anonymous functions pairs the wrong ones when an edit adds one above: an old one-line callback then "grows" to
  // the complexity of a different function (seen on mikro-orm-8227: `(anonymous)` ccn 1 -> 18).
  const OLD = ["const a = items.map((x) => {", "  return x;", "});", "const b = rows.filter((r) => {", "  return r.ok && r.live;", "});"];
  const NEW = ["const z = list.forEach((y) => {", "  if (y) go(y);", "});", ...OLD];
  const fns = (lines, specs) => specs.map(([start, ccn]) => ({ file: "src/a.ts", name: "(anonymous)", start, end: start + 2, ccn, nloc: 3, params: 1 }));
  test("an anonymous function keeps its key when another one is added above it", () => {
    const before = functionKeys(fns(OLD, [[1, 1], [4, 18]]), OLD.join("\n"));
    const after = functionKeys(fns(NEW, [[1, 2], [4, 1], [7, 18]]), NEW.join("\n"));
    assert.equal(after[1].key, before[0].key, "items.map callback");
    assert.equal(after[2].key, before[1].key, "rows.filter callback");
    assert.ok(!before.some((f) => f.key === after[0].key), "the new callback has a new key");
  });
  test("so the delta reports no growth for the shifted callbacks", () => {
    const budgets = { ...DEFAULT_BUDGETS, "ccn.warn": 10 };
    const base = { findings: [], functions: functionKeys(fns(OLD, [[1, 1], [4, 18]]), OLD.join("\n")) };
    const cur = { findings: [], functions: functionKeys(fns(NEW, [[1, 2], [4, 1], [7, 18]]), NEW.join("\n")) };
    assert.deepEqual(delta(cur, base, { allow: [] }, budgets, "src/a.ts"), []);
  });
  test("named functions keep their name keys", () => {
    const k = functionKeys([{ file: "src/a.ts", name: "route", start: 1, end: 2 }], "function route() {\n}");
    assert.equal(k[0].key, "src/a.ts::route#0");
  });
});

describe("exit codes", () => {
  test("3 when the analyze:file row is missing", () => {
    const dir = repo({ "src/q.py": SAFE }, { file: false });
    assert.equal(main(["file", "src/q.py"], dir).code, 3);
  });
  test("4 when every analyzer fails; one failing analyzer is listed as not verified", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { "AGENTS.md": agents().replace(`node ${LIZ} {file}`, "no-such-analyzer-xyz {file}") });
    write(dir, { "src/q.py": UNSAFE });
    const r = main(["file", "src/q.py"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /Not verified: `no-such-analyzer-xyz` not installed/);
    write(dir, { "AGENTS.md": agents().replace(/`node [^`]+` and `node [^`]+`/, "`no-such-analyzer-xyz {file}`") });
    assert.equal(main(["file", "src/q.py"], dir).code, 4);
  });
  test("4 on a timeout", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { "src/q.py": UNSAFE });
    const r = spawnSync("node", [SCRIPT, "file", "src/q.py", "--timeout-ms", "300"], { cwd: dir, encoding: "utf8", env: { ...process.env, FAKE_SAST_SLEEP: "3000" } });
    assert.equal(r.status, 4, r.stderr);
  });
  test("2 on a usage error", () => {
    const dir = repo({});
    assert.equal(spawnSync("node", [SCRIPT, "nope"], { cwd: dir }).status, 2);
    assert.equal(spawnSync("node", [SCRIPT, "baseline", "allow", "abc"], { cwd: dir }).status, 2);
  });
});

describe("digest", () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    tool: "opengrep", ruleId: `sec-r${i}`, level: i % 2 ? "warning" : "error", file: "a.py", line: 10 * (i + 1),
    message: `${"x".repeat(200)} Fix: ${"y".repeat(200)}`, help: "", fp: `${i}`.padStart(12, "0"),
  }));
  test("caps at 1,500 characters with long messages, errors first, long messages cut", () => {
    const t = digest(many, { scope: "a.py" });
    assert.ok(t.length <= 1500, t.length);
    assert.match(t, /\+3 more\. Not verified: none\.$/);
    assert.equal((t.match(/^\d\. ERROR/gm) ?? []).length, 4);
    assert.ok(t.split("\n").every((l) => l.length <= 160), "each line is short");
  });
  test("caps at 5 findings with short messages", () => {
    const t = digest(many.map((f) => ({ ...f, message: "short. Fix: do x." })), { scope: "a.py" });
    assert.match(t, /\+2 more\. Not verified: none\.$/);
    assert.equal((t.match(/^\d\. /gm) ?? []).length, 5);
  });
  test("sorts by distance from the edited line inside one severity", () => {
    const two = [many[0], many[2]];
    assert.match(digest(two, { scope: "a.py", near: [30] }), /^1\. ERROR sec\/r2/m);
  });
  test("empty when nothing is new", () => {
    assert.equal(digest([], { scope: "a.py" }), "");
  });
});

describe("baseline", () => {
  test("record makes a committed baseline that hides old findings; allow hides one on purpose", () => {
    const dir = repo({ "src/a.py": SAFE });
    write(dir, { "src/a.py": UNSAFE });
    git(dir, "commit", "-qam", "legacy debt");
    write(dir, { "AGENTS.md": agents() });
    const rec = main(["baseline", "record"], dir);
    assert.equal(rec.code, 0, rec.text);
    const text = readFileSync(join(dir, ".shark/health-baseline.json"), "utf8");
    const b = JSON.parse(text);
    assert.equal(Object.keys(b.files["src/a.py"].findings).length, 1);
    // T-20261204-da81: the committed baseline has the 2-space indent that formatters such as Prettier keep as it is.
    assert.equal(text, `${JSON.stringify(b, null, 2)}\n`);
    write(dir, { "src/a.py": UNSAFE + UNSAFE.replace("find", "find2") });
    const r = main(["file", "src/a.py", "--base", "HEAD~1"], dir);
    assert.equal(r.findings.length, 1, r.text);
    const id = r.findings[0].fp;
    assert.equal(main(["baseline", "allow", id], dir).code, 2, "a reason is required");
    assert.equal(main(["baseline", "allow", id, "--reason", "test fixture"], dir).code, 0);
    assert.equal(main(["file", "src/a.py", "--base", "HEAD~1"], dir).code, 0);
  });
  test("a lane writes its own allow file; fold moves it into the baseline", () => {
    const dir = repo({ "src/a.py": SAFE });
    write(dir, { "src/a.py": UNSAFE });
    const id = main(["file", "src/a.py"], dir).findings[0].fp;
    main(["baseline", "allow", id, "--reason", "spike", "--lane", "lane-a"], dir);
    assert.ok(existsSync(join(dir, ".shark/health-allow/lane-a.json")));
    assert.ok(!existsSync(join(dir, ".shark/health-baseline.json")), "the lane does not write the baseline");
    assert.equal(main(["file", "src/a.py"], dir).code, 0);
    const f = main(["baseline", "fold"], dir);
    assert.match(f.text, /folded 1 allow entries/);
    assert.ok(!existsSync(join(dir, ".shark/health-allow/lane-a.json")));
    assert.equal(JSON.parse(readFileSync(join(dir, ".shark/health-baseline.json"), "utf8")).allow[0].id, id);
  });
  test("compare lists new and fixed findings", () => {
    const dir = repo({ "src/a.py": UNSAFE, "src/b.py": SAFE });
    write(dir, { "src/a.py": SAFE, "src/b.py": UNSAFE.replace("find", "g") });
    const r = main(["baseline", "compare"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /1 new, 0 worsened, 1 fixed/);
    assert.match(r.text, /^fixed: sec\/sql-string-concat src\/a.py:2$/m);
  });
});

describe("diff and sarif", () => {
  test("diff reports the new findings of all changed files and says arch:check is missing", () => {
    const dir = repo({ "src/a.py": SAFE, "src/b.py": SAFE });
    write(dir, { "src/a.py": UNSAFE, "src/c.py": UNSAFE.replace("find", "h") });
    const r = main(["diff"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /code-health: 2 new in the diff/);
    assert.match(r.text, /src\/a.py:2/);
    assert.match(r.text, /src\/c.py:2/);
    assert.match(r.text, /Not verified: arch:check missing\./);
  });
  test("sarif --only filters by category", () => {
    const dir = repo({ "src/a.py": UNSAFE + branches("route", 12) });
    const out = join(dir, "out.sarif");
    assert.equal(main(["sarif", "--out", out], dir).code, 0);
    const all = JSON.parse(readFileSync(out, "utf8")).runs.flatMap((r) => r.results.map((x) => x.ruleId));
    assert.deepEqual(all.sort(), ["cx-ccn", "shark.rules.sec-sql-string-concat"]);
    main(["sarif", "--out", out, "--only", "sec,arch"], dir);
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).runs.flatMap((r) => r.results.map((x) => x.ruleId)), ["shark.rules.sec-sql-string-concat"]);
  });
});

describe("rules add", () => {
  test("copies the starter rules for the languages of the project and keeps a rule file that exists", () => {
    const dir = repo({ "app.py": SAFE, "web/f.ts": "export const a = 1;\n", ".shark/rules/sec-python.yaml": "rules: [] # project copy\n" });
    const r = main(["rules", "add"], dir);
    assert.equal(r.code, 0);
    assert.match(r.text, /added: sec-javascript\.yaml/);
    assert.match(r.text, /kept: sec-python\.yaml/);
    assert.match(readFileSync(join(dir, ".shark/rules/sec-javascript.yaml"), "utf8"), /id: sec-sql-string-concat/);
    assert.equal(readFileSync(join(dir, ".shark/rules/sec-python.yaml"), "utf8"), "rules: [] # project copy\n");
  });
  // T-20261204-1687: the product bench graded gin and fd with "security not checked"; Go and Rust now have rules.
  test("a Go and Rust project gets the Go and Rust rules", () => {
    const dir = repo({ "main.go": "package main\n", "src/main.rs": "fn main() {}\n" });
    const r = main(["rules", "add"], dir);
    assert.match(r.text, /added: sec-go\.yaml, sec-rust\.yaml/);
    assert.match(readFileSync(join(dir, ".shark/rules/sec-go.yaml"), "utf8"), /languages: \[go\]/);
    assert.match(readFileSync(join(dir, ".shark/rules/sec-rust.yaml"), "utf8"), /languages: \[rust\]/);
  });
  test("a project with no language that has starter rules gets none", () => {
    const dir = repo({ "main.rb": "puts 1\n" });
    const r = main(["rules", "add"], dir);
    assert.equal(r.code, 0);
    assert.match(r.text, /no starter rules/);
    assert.equal(existsSync(join(dir, ".shark/rules")), false);
  });
});

describe("command dispatch", () => {
  test("a name the object inherits is a usage error, not a command", () => {
    const dir = repo({});
    for (const argv of [["constructor"], ["toString"], ["baseline"], ["baseline", "nope"], ["file"]]) assert.equal(main(argv, dir).code, 2, argv.join(" "));
  });
});

describe("arch:check with dependency-cruiser", () => {
  const archRow = (extra = "") => ({ "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`arch:check\` | \`${extra}node ${DEPCRUISE}\` | |\n` });
  const DOCTOR = 'import { s } from "../../code-health/scripts/sarif.mjs";\nimport { h } from "../../../hooks/h.mjs";\nimport { y } from "./b.mjs";\nimport { t } from "../../code-health/scripts/sarif.test.mjs";\n';
  test("its JSON output is read as architecture findings at the import lines", () => {
    const dir = repo({ "skills/init/scripts/doctor.mjs": DOCTOR });
    write(dir, archRow());
    const r = main(["arch"], dir);
    assert.equal(r.code, 1, r.text);
    assert.equal(r.findings.length, 8);
    assert.ok(r.findings.every((f) => f.ruleId.startsWith("arch-")));
    assert.equal(r.findings.find((f) => f.ruleId === "arch-hooks-are-outer").line, 2);
    assert.match(r.text, /ERROR arch\/[a-z-]+  L\d/);
  });
  test("the grade counts each violation as an architecture break", () => {
    const dir = repo({ "skills/init/scripts/doctor.mjs": DOCTOR });
    write(dir, archRow());
    const arch = main(["grade", "--force"], dir).grade.dimensions.find((d) => d.name === "architecture");
    assert.equal(arch.score, 20, "8 breaks at 10 points each");
  });
  test("a Node version that dependency-cruiser refuses is named, not reported as missing SARIF", () => {
    const dir = repo({});
    write(dir, archRow("FAKE_DEPCRUISE_OLD_NODE=1 "));
    const r = main(["arch"], dir);
    assert.equal(r.code, 4);
    assert.match(r.text, /does not run on this Node version \(25\.8\.1\); it needs \^22\|\|\^24\|\|>=26/);
  });
});

describe("arch:check with import-linter", () => {
  // Seen 2026-11-29: doctor suggests `lint-imports` for a project with an import-linter config, but health.mjs read
  // only SARIF, Lizard and dependency-cruiser JSON, so the row always failed: "exit 1, no SARIF or Lizard output".
  const row = (env = "") => ({ "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`arch:check\` | \`${env}node ${LINT_IMPORTS}\` | |\n` });
  const PY = { "app/db/repo.py": "from app.web import views\nimport app.domain.model\n", "app/domain/model.py": "import app.web.views\n", "app/web/views.py": "x = 1\n" };
  test("its report is read as architecture findings at the import lines", () => {
    const dir = repo(PY);
    write(dir, row());
    const r = main(["arch"], dir);
    assert.equal(r.code, 1, r.text);
    assert.equal(r.findings.length, 5);
    assert.ok(r.findings.every((f) => f.ruleId.startsWith("arch-")));
  });
  test("all contracts kept: the check passes", () => {
    const dir = repo(PY);
    write(dir, row("FAKE_LINT_IMPORTS_KEPT=1 "));
    const r = main(["arch"], dir);
    assert.equal(r.code, 0, r.text);
    assert.equal(r.findings.length, 0);
  });
  // Found 2026-12-01 (review F6): a broken contract whose text has no import lines gave exit 0 and architecture A+.
  test("a broken contract that cannot be read is never a clean check", () => {
    const report = "Contracts: 0 kept, 1 broken.\n\n\n----------------\nBroken contracts\n----------------\n\nNo cycles\n---------\n\n- .blue -> .green (3 imports)\n\n";
    const dir = repo({ ...PY, "report.txt": report, "lint.sh": "cat report.txt\nexit 1\n" });
    write(dir, { "AGENTS.local.md": row()["AGENTS.local.md"].replace(/`node .*`/, "`sh lint.sh`") });
    const arch = main(["arch"], dir);
    assert.equal(arch.code, 1, arch.text);
    assert.match(arch.text, /Not verified: .*broken contract.*No cycles/);
    const g = main(["grade", "--force"], dir).grade;
    assert.equal(g.dimensions.find((d) => d.name === "architecture").grade, null);
    assert.equal(g.overall.grade, "C");
  });
});

describe("generated files (.gitattributes linguist-generated)", () => {
  // Seen 2026-11-29: the stop review blocked on 6 complexity findings in make-colors.js, a file that a tool generates
  // and whose header says not to edit it. A file that .gitattributes marks linguist-generated is not reviewed or graded.
  const ATTR = { ".gitattributes": "gen/*.py linguist-generated=true\n" };
  test("generatedPaths lists only the marked files", () => {
    const dir = repo({ ...ATTR, "gen/colors.py": SAFE, "src/q.py": SAFE });
    assert.deepEqual([...generatedPaths(dir, ["gen/colors.py", "src/q.py"])], ["gen/colors.py"]);
    assert.deepEqual([...generatedPaths(dir, [])], []);
  });
  test("diff does not review a changed generated file", () => {
    const dir = repo({ ...ATTR, "gen/colors.py": SAFE, "src/q.py": SAFE });
    write(dir, { "gen/colors.py": branches("unpack", 30), "src/q.py": branches("mine", 30) });
    const r = main(["diff"], dir);
    assert.deepEqual([...new Set(r.findings.map((f) => f.file))], ["src/q.py"]);
  });
  test("the grade does not count a generated file", () => {
    const dir = repo({ ...ATTR, "gen/colors.py": branches("unpack", 30), "src/q.py": SAFE });
    const quality = main(["grade", "--force"], dir).grade.dimensions.find((d) => d.name === "quality");
    assert.equal(quality.score, 100);
  });
});

describe("the analyzer cache", () => {
  // Seen 2026-11-29: the shark-overdrive pane reviews every file changed since the session start; with 82 files,
  // `diff --base` took 3 min 11 s, and the pane stopped it at 60 s, so the block never updated. The working copy
  // was analyzed again on each run; only the base side was cached.
  const counted = (fn) => {
    const file = join(mkdtempSync(join(tmpdir(), "liz-count-")), "runs");
    dirs.push(dirname(file));
    process.env.FAKE_LIZARD_COUNT = file;
    try {
      fn();
    } finally {
      delete process.env.FAKE_LIZARD_COUNT;
    }
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : [];
  };
  test("a second diff with no edit runs no analyzer; an edit reruns only the edited file", () => {
    const dir = repo({ "src/a.py": SAFE, "src/b.py": SAFE });
    write(dir, { "src/a.py": branches("fa", 3), "src/b.py": branches("fb", 3) });
    assert.ok(counted(() => main(["diff"], dir)).length >= 2, "the first diff analyzes both files");
    assert.deepEqual(counted(() => main(["diff"], dir)), [], "nothing changed: every side comes from the cache");
    write(dir, { "src/a.py": branches("fa", 4) });
    const again = counted(() => main(["diff"], dir));
    assert.equal(again.length, 1, again.join(", "));
    assert.match(again[0], /src\/a\.py$/);
  });
  test("two files with the same content keep their own paths", () => {
    const dir = repo({ "src/a.py": SAFE, "src/b.py": SAFE });
    write(dir, { "src/a.py": UNSAFE, "src/b.py": UNSAFE });
    const files = main(["diff"], dir).findings.map((f) => f.file).sort();
    assert.deepEqual(files, ["src/a.py", "src/b.py"]);
  });
  test("an edited file that a command names (a rule file) runs the analyzers again", () => {
    const dir = repo({ "src/a.py": SAFE });
    write(dir, { "rules.yaml": "rules: []\n", "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`analyze:file\` | \`node ${LIZ} {file} rules.yaml\` | |\n` });
    write(dir, { "src/a.py": branches("fa", 3) });
    counted(() => main(["diff"], dir));
    assert.deepEqual(counted(() => main(["diff"], dir)), []);
    write(dir, { "rules.yaml": "rules: [x]\n" });
    assert.equal(counted(() => main(["diff"], dir)).length, 2, "both sides of the file: the working copy and the base");
  });

  // Found 2026-12-01 (review F8): the key held only files that the row names, so a new rule in a folder, or in a
  // configuration file that the tool finds itself, kept an old clean result.
  const clean = `{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"opengrep"}},"results":[]}]}`;
  const bad = clean.replace('"results":[]', '"results":[{"ruleId":"sec-x","level":"error","message":{"text":"bad"},"locations":[{"physicalLocation":{"artifactLocation":{"uri":"src/a.py"},"region":{"startLine":2}}}]}]');
  for (const [what, cmd, config] of [["a rule folder that the row names", "sh sec.sh -f rules {file}", "rules/out.json"], ["a configuration file that the tool finds", "sh sec.sh {file}", "tool.json"]]) {
    test(`an edit of ${what}: the next check finds it, and the review is stale`, () => {
      const dir = repo({ "src/a.py": "def a():\n    return 1\n", "sec.sh": `cat ${config}\n`, [config]: clean, ...rows(`| \`analyze:file\` | \`${cmd}\` | |\n`) });
      write(dir, { "src/a.py": "def a():\n    return 2\n" });
      assert.equal(main(["review"], dir).code, 0);
      assert.deepEqual(main(["review", "--status"], dir).review.stale, []);
      write(dir, { [config]: bad });
      assert.deepEqual(main(["review", "--status"], dir).review.stale, ["src/a.py"]);
      assert.deepEqual([main(["file", "src/a.py"], dir).code, main(["diff"], dir).code], [1, 1]);
    });
  }

  test("a script of the project can read any file: its results are not cached", () => {
    const dir = repo({ "src/a.py": SAFE, "sec.sh": "cat src/out.py\n", "src/out.py": clean, ...rows("| `analyze:file` | `sh sec.sh {file}` | |\n") });
    write(dir, { "src/a.py": "def a():\n    return 2\n" });
    assert.equal(main(["file", "src/a.py"], dir).code, 0);
    write(dir, { "src/out.py": bad });
    assert.equal(main(["file", "src/a.py"], dir).code, 1);
  });

  test("a rule folder outside .shark/rules that only the grade row names grades again", () => {
    const dir = repo({ "a.py": SAFE, "sec.sh": `${NO_BREAKS}\n`, ".gitignore": "rules/\n", ...rows("| `analyze:full` | `sh sec.sh -f rules` | |\n") });
    write(dir, { "rules/a.yaml": "x\n" });
    const isStale = () => main(["grade", "--cached"], dir).grade.stale;
    main(["grade", "--force"], dir);
    assert.equal(isStale(), false);
    write(dir, { "rules/new.yaml": "x\n" });
    assert.equal(isStale(), true);
  });
});

describe("security grade: languages no analyzer covers", () => {
  // Seen 2026-11-29: a Go project whose rows ran only Lizard (or opengrep with Python and JS rules) graded security A+.
  const shim = () => {
    const bin = mkdtempSync(join(tmpdir(), "liz-bin-"));
    dirs.push(bin);
    writeFileSync(join(bin, "lizard"), `#!/bin/sh\nexec node ${LIZ} "$@"\n`, { mode: 0o755 });
    return bin;
  };
  const go = { "go.mod": "module x\n", "a/a.go": "package a\n", "a/b.go": "package a\n", "a/c.go": "package a\n" };
  test("a Lizard-only full row on a Go project: security is not checked, and says which language", () => {
    const dir = repo(go);
    write(dir, { ".shark/local/AGENTS.md": "## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| `analyze:full` | `lizard --csv .` | |\n" });
    const path = process.env.PATH;
    process.env.PATH = `${shim()}:${path}`;
    try {
      const g = main(["grade", "--force"], dir).grade;
      const sec = g.dimensions.find((d) => d.name === "security");
      assert.equal(sec.score, null);
      assert.match(sec.reason, /not checked for go/);
    } finally {
      process.env.PATH = path;
    }
  });
  // Found 2026-12-01 (review F5): `python3 -m lizard` counted as an unknown tool that covers every language.
  for (const cmd of ["python3 -m lizard --csv .", "uv run lizard --csv .", "bash -c 'lizard --csv .'"]) {
    test(`\`${cmd}\` alone: security is not checked, and caps the grade`, () => {
      const csv = `3,1,10,0,2,"a@1-2@./a.py","./a.py","a","a( )",1,2`;
      const dir = repo({ "a.py": SAFE, ...rows(`| \`analyze:full\` | \`${cmd}\` | |\n`) });
      const bin = shim();
      for (const name of ["python3", "uv", "lizard"]) writeFileSync(join(bin, name), `#!/bin/sh\necho '${csv}'\n`, { mode: 0o755 });
      const path = process.env.PATH;
      process.env.PATH = `${bin}:${path}`;
      try {
        const g = main(["grade", "--force"], dir).grade;
        assert.deepEqual([dimOf(g, "security").score, dimOf(g, "quality").grade, g.overall.grade], [null, "A+", "C"]);
        assert.deepEqual(g.overall.cappedBy, ["security not checked for python"]);
      } finally {
        process.env.PATH = path;
      }
    });
  }
});

describe("round 6", () => {
  test("the duplicate rate of `lizard -Eduplicate` in analyze:full reaches the grade, and its blocks are not functions", () => {
    const out = "NLOC,CCN,token,PARAM,length,location,file,function,long_name,start,end\n1,1,5,1,1,\"f@1-1@a.py\",\"a.py\",\"f\",\"f( a )\",1,1\nDuplicates\n===================================\nDuplicate block:\n--------------------------\na.py:1 ~ 9\nb.py:1 ~ 9\n^^^^^^^^^^^^^^^^^^^^^^^^^^\n\nTotal duplicate rate: 12.00%\nTotal unique rate: 90.00%\n";
    const dir = repo({ "a.py": SAFE, "out.txt": out, "lizard.sh": "cat out.txt\n", ...rows("| `analyze:full` | `sh lizard.sh` | |\n") });
    const d = dimOf(main(["grade", "--force"], dir).grade, "quality");
    assert.match(d.reason, /1 function in budget, 12% duplicate/);
    assert.equal(d.score, 91);
  });

  test("the grade leaves out the files of a nested working tree (a lane worktree), and its duplicate rate is not verified then", () => {
    const row = (file, ccn) => `1,${ccn},5,1,1,"f@1-1@${file}","${file}","f","f( a )",1,1`;
    const out = `NLOC,CCN,token,PARAM,length,location,file,function,long_name,start,end\n${row("a.py", 1)}\n${row(".claude/worktrees/w1/a.py", 30)}\nDuplicates\n===================================\nDuplicate block:\n--------------------------\na.py:1 ~ 9\n.claude/worktrees/w1/a.py:1 ~ 9\n^^^^^^^^^^^^^^^^^^^^^^^^^^\n\nTotal duplicate rate: 40.00%\nTotal unique rate: 60.00%\n`;
    const dir = repo({ "a.py": SAFE, "out.txt": out, "lizard.sh": "cat out.txt\n", ...rows("| `analyze:full` | `sh lizard.sh` | |\n") });
    mkdirSync(join(dir, ".claude/worktrees/w1"), { recursive: true });
    writeFileSync(join(dir, ".claude/worktrees/w1/.git"), "gitdir: elsewhere\n");
    writeFileSync(join(dir, ".claude/worktrees/w1/a.py"), SAFE);
    const { grade } = main(["grade", "--force"], dir);
    const d = dimOf(grade, "quality");
    assert.match(d.reason, /1 function in budget/);
    assert.doesNotMatch(d.reason, /duplicate|over/);
    assert.match(JSON.stringify(grade), /duplicate rate not verified: the scan read 1 file in a nested working tree \(\.claude\/worktrees\/w1\)/);
  });

  test("a check of one file keeps the other files in last-health.sarif", () => {
    const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE });
    write(dir, { "src/q.py": UNSAFE, "src/r.py": UNSAFE });
    main(["diff"], dir);
    const files = () => JSON.parse(readFileSync(join(dir, ".git/shark-health/last-health.sarif"), "utf8")).runs.flatMap((r) => r.results).map((x) => x.locations[0].physicalLocation.artifactLocation.uri).sort();
    assert.deepEqual(files(), ["src/q.py", "src/r.py"]);
    write(dir, { "src/q.py": SAFE });
    main(["file", "src/q.py"], dir);
    assert.deepEqual(files(), ["src/r.py"], "the fixed file is gone, the other one stays");
  });

  test("with a gate row, only a run of the gate makes the code tested; any red run still counts", () => {
    const gate = (row) => repo({ "a.py": SAFE, "AGENTS.local.md": `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`gate:fast\` | \`${row}\` | |\n` });
    const state = (dir) => testState(loadProject(dir));
    const green = "==== 1 passed in 0.1s ====";
    const dir = gate("make fast");
    recordTestRun(dir, "pytest tests/one.py", green);
    assert.equal(state(dir), "stale", "one file is not the gate");
    recordTestRun(dir, "make fast", "", { exit: "ok" });
    assert.equal(state(dir), "green");
    recordTestRun(dir, "pytest tests/one.py", "==== 1 failed in 0.1s ====");
    assert.equal(state(dir), "red");
    const scoped = gate("make scoped PATHS=<paths>");
    recordTestRun(scoped, "make scoped PATHS=src/a", green);
    assert.equal(state(scoped), "green", "a placeholder in the row stands for any value");
  });

});

describe("operator status --json", () => {
  const onFor = (cwd, session) => JSON.parse(spawnSync("node", [SCRIPT, "operator", "status", "--session", session, "--json"], { cwd, encoding: "utf8" }).stdout).operator.on;

  test("on for the session that has its marker", () => {
    const dir = repo({ "src/q.py": SAFE });
    recordOperatorStart(dir, "s-1", { session_id: "s-1", source: "startup", at: 1 });
    assert.equal(onFor(dir, "s-1"), true);
  });

  test("off for another session", () => {
    const dir = repo({ "src/q.py": SAFE });
    recordOperatorStart(dir, "s-1", { session_id: "s-1", source: "startup", at: 1 });
    assert.equal(onFor(dir, "s-2"), false);
  });

  test("off when a marker names another session", () => {
    const dir = repo({ "src/q.py": SAFE });
    recordOperatorStart(dir, "s-1", { session_id: "s-9", source: "startup", at: 1 });
    assert.equal(onFor(dir, "s-1"), false);
  });

  test("off when the operator folder does not exist", () => {
    assert.equal(onFor(repo({ "src/q.py": SAFE }), "s-1"), false);
  });

  test("off when the marker is not JSON", () => {
    const dir = repo({ "src/q.py": SAFE });
    write(dir, { ".git/shark-health/operator/s-1.json": "{not json" });
    assert.equal(onFor(dir, "s-1"), false);
  });

  test("a session id with odd characters finds its marker", () => {
    const dir = repo({ "src/q.py": SAFE });
    recordOperatorStart(dir, "a/b c", { session_id: "a/b c", source: "startup", at: 1 });
    assert.equal(onFor(dir, "a/b c"), true);
  });

  test("a missing --session is a usage error", () => {
    const dir = repo({ "src/q.py": SAFE });
    const ran = spawnSync("node", [SCRIPT, "operator", "status"], { cwd: dir, encoding: "utf8" });
    assert.equal(ran.status, 2);
    assert.match(ran.stdout + ran.stderr, /operator status needs --session/);
  });
});

// Owner, 2026-12-16: the tips teach how to use shark (.shark/local/notes/shark-skills-tips.md), in the entry shape of
// the spinnerTipsOverride setting, so the mod can pick by priority and by the time since each tip showed.
describe("tips --json", () => {
  const tips = () => JSON.parse(spawnSync("node", [SCRIPT, "tips", "--json"], { cwd: repo({ "src/q.py": SAFE }), encoding: "utf8" }).stdout);
  const SKILLS = new Set(readdirSync(join(dirname(SCRIPT), "..", "..")).filter((name) => existsSync(join(dirname(SCRIPT), "..", "..", name, "SKILL.md"))));

  test("each entry has the shape and the limits of a spinner tip, with a unique id", () => {
    const { code, entries } = tips();
    assert.equal(code, 0);
    assert.equal(entries.length, 45);
    for (const e of entries) {
      assert.match(e.id, /^shark\.[a-e]\d\d$/, e.id);
      assert.ok(e.text.length > 0 && e.text.length <= 500 && !/[\n\r\t\u001b]/.test(e.text), e.id);
      assert.ok(Number.isInteger(e.priority) && e.priority >= -10 && e.priority <= 10, e.id);
      assert.ok(Number.isInteger(e.cooldownSessions) && e.cooldownSessions >= 0 && e.cooldownSessions <= 1000, e.id);
      assert.ok(["setup", "working", "guards", "quality", "continuity"].includes(e.category), e.id);
    }
    assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
  });

  test("tips stays the list of texts, for a reader of the old answer", () => {
    const { tips: texts, entries } = tips();
    assert.deepEqual(texts, entries.map((e) => e.text));
  });

  test("each skill that a tip names exists, and no tip names a script path that a user project does not have", () => {
    for (const { id, text } of tips().entries) {
      for (const [, name] of text.matchAll(/\/shark:([a-z-]+)/g)) assert.ok(SKILLS.has(name), `${id}: /shark:${name}`);
      assert.doesNotMatch(text, /node skills\/|\.mjs\b|\/shark-/, id);
    }
  });

  test("it works outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "health-nogit-"));
    dirs.push(dir);
    assert.equal(JSON.parse(spawnSync("node", [SCRIPT, "tips", "--json"], { cwd: dir, encoding: "utf8" }).stdout).entries.length, 45);
  });
});

describe("paths --json", () => {
  const pathsOf = (cwd) => JSON.parse(spawnSync("node", [SCRIPT, "paths", "--json"], { cwd, encoding: "utf8" }).stdout);

  test("the kit scripts exist and the state files are in the git folder", () => {
    const dir = repo({ "src/q.py": SAFE });
    const { code, paths } = pathsOf(dir);
    const gitDir = git(dir, "rev-parse", "--absolute-git-dir");
    assert.equal(code, 0);
    assert.ok(existsSync(paths.reviewHook), paths.reviewHook);
    assert.ok(existsSync(paths.decisionsScript), paths.decisionsScript);
    assert.equal(paths.testsFile, join(gitDir, "shark-health", "tests.json"));
    assert.equal(paths.operatorDir, join(gitDir, "shark-health", "operator"));
  });

  test("a subfolder of the work tree gives the same paths", () => {
    const dir = repo({ "src/q.py": SAFE });
    const top = pathsOf(dir);
    assert.equal(typeof top.paths?.testsFile, "string");
    assert.deepEqual(pathsOf(join(dir, "src")), top);
  });

  test("a linked work tree gives its own git folder", () => {
    const dir = repo({ "src/q.py": SAFE });
    const linked = join(mkdtempSync(join(tmpdir(), "health-linked-")), "wt");
    dirs.push(dirname(linked));
    git(dir, "worktree", "add", "-q", "-b", "side", linked);
    const { paths } = pathsOf(linked);
    assert.equal(paths.testsFile, join(git(linked, "rev-parse", "--absolute-git-dir"), "shark-health", "tests.json"));
    assert.notEqual(paths.testsFile, pathsOf(dir).paths.testsFile);
  });
});
