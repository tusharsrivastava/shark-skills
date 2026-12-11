import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cmdGrade, DEFAULT_BUDGETS, delta, digest, dismissedRuns, functionKeys, generatedPaths, handoffFacts, lastTestRun, loadProject, main, projectOptedIn, readBudgets, readCommands, recordOperatorStart, recordStagedRun, recordTestRun, redRuns, runRow, stagedFingerprint, stagedTestState, startGrade, testCoverage, testState } from "./health.mjs";

const SCRIPT = fileURLToPath(new URL("./health.mjs", import.meta.url));
const SAST = fileURLToPath(new URL("./testdata/fake-sast.mjs", import.meta.url));
const LIZ = fileURLToPath(new URL("./testdata/fake-lizard.mjs", import.meta.url));
const DEPCRUISE = fileURLToPath(new URL("./testdata/fake-depcruise.mjs", import.meta.url));
const LINT_IMPORTS = fileURLToPath(new URL("./testdata/fake-lint-imports.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function agents({ file = true, budgets = "" } = {}) {
  const row = file ? `| \`analyze:file\` | \`node ${SAST} {file}\` and \`node ${LIZ} {file}\` | under 2 s |\n` : "";
  return `# AGENTS.md: demo\n\n## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`gate:fast\` | \`pytest\` | |\n${row}\n${budgets}\n## Invariants\n`;
}

// A complete project: every dimension has a check. Without it the grade is at most C (D-20261130-e1c0).
const NO_BREAKS = `echo '{"version":"2.1.0","runs":[]}'`;
const rows = (more = "") => ({ "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`arch:check\` | \`${NO_BREAKS}\` | |\n${more}` });
const ARCH_OK = rows();

function repo(files, opts) {
  const dir = mkdtempSync(join(tmpdir(), "health-test-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, { "AGENTS.md": agents(opts), ...files });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

const SAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = ?", (customer_id,))\n`;
const UNSAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = " + customer_id)\n`;
const LEGACY = `def old(db, x):\n    return db.execute("SELECT 1 WHERE x = " + x)\n\n`;
const branches = (name, n) => `def ${name}(a):\n${Array.from({ length: n }, (_, i) => `    if a == ${i}:\n        return ${i}\n`).join("")}    return -1\n`;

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

// Owner decision 2026-11-29: the kit owns the test results and the handoff facts; the side pane only draws them.
// Before, the pane parsed test output and HANDOFF.md itself, so the pane and `health.mjs grade` could disagree.
describe("the last test run", () => {
  test("a test command's counts are recorded in the git folder, not in the work tree", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(recordTestRun(dir, "cat log.txt", "==== 2 failed, 8 passed in 1.0s ===="), null);
    const run = recordTestRun(dir, "pytest -q", "==== 2 failed, 8 passed in 1.0s ====");
    assert.deepEqual([run.command, run.passed, run.failed], ["gate:fast", 8, 2]);
    assert.deepEqual(lastTestRun(loadProject(dir)), run);
    assert.equal(git(dir, "status", "--porcelain"), "");
  });

  test("failing tests cap the grade at C; the next green run lifts the cap without a new scan", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], dir);
    recordTestRun(dir, "pytest", "==== 2 failed, 8 passed in 1.0s ====");
    const red = main(["grade"], dir).grade;
    assert.equal(red.overall.grade, "C");
    assert.deepEqual(red.overall.cappedBy, ["2 failing tests"]);
    assert.deepEqual([red.tests.passed, red.tests.failed], [8, 2]);
    recordTestRun(dir, "pytest", "==== 10 passed in 1.0s ====");
    const green = main(["grade"], dir).grade;
    assert.equal(green.cached, true);
    assert.notEqual(green.overall.grade, "C");
    assert.equal(green.tests.failed, 0);
  });
});

describe("recordTestRun with the context of a gate row", () => {
  const GO_ROW = "| `gate:fast` | `go vet ./... && go test ./...` | |\n";
  const goRepo = () => repo({ "a.go": "package a\n", "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n${GO_ROW}` });

  test("a step of the row that runs alone is partial, and whole with the other steps as context", () => {
    const alone = goRepo();
    recordTestRun(alone, "go test ./...", "ok\tpkg\t0.1s\n", { exit: "ok" });
    assert.deepEqual([testState(loadProject(alone)), testCoverage(loadProject(alone))], ["green", "partial"]);
    const whole = goRepo();
    recordTestRun(whole, "go test ./...", "ok\tpkg\t0.1s\n", { exit: "ok", context: [{ command: "go vet ./...", dir: whole }] });
    assert.deepEqual([testState(loadProject(whole)), testCoverage(loadProject(whole))], ["green", "whole"]);
  });
});

describe("a cut test run (D-20261129-29e5)", () => {
  test("it replaces an older green run: never a stale A+; visible failures cap the grade", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    main(["grade", "--force"], dir);
    recordTestRun(dir, "pytest", "==== 10 passed in 1.0s ====");
    const cut = recordTestRun(dir, "pytest | tail -5", "FAILED tests/test_a.py::test_x - AssertionError\n");
    assert.deepEqual([cut.cut, cut.failing, cut.passed], [true, true, null]);
    const g = main(["grade"], dir).grade;
    assert.equal(g.overall.grade, "C");
    assert.deepEqual(g.overall.cappedBy, ["failing tests (output cut)"]);
  });
});

describe("handoff", () => {
  const queuedIn = (list) => {
    const dir = repo({ "a.py": SAFE, "HANDOFF.md": `# H\n\n## Queue\n\n${list}` });
    return handoffFacts(loadProject(dir)).queued;
  };

  test("Next items and the Queue size of the handoff file; null without one", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(handoffFacts(loadProject(dir)), null);
    write(dir, { "HANDOFF.md": "# Handoff\n\n## Next\n\n1. **Fix** the `split`\n2. Ship it\n\n## Queue\n\n- a\n- b\n- c\n" });
    assert.deepEqual(handoffFacts(loadProject(dir)), { path: "HANDOFF.md", next: ["Fix the split", "Ship it"], queue: 3, queued: ["a", "b", "c"], backlog: [] });
    const out = spawnSync("node", [SCRIPT, "handoff", "--json"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(JSON.parse(out.stdout).handoff, { path: "HANDOFF.md", next: ["Fix the split", "Ship it"], queue: 3, queued: ["a", "b", "c"], backlog: [] });
  });

  test("the task store, when it has items, gives the open Next, Queue and Backlog items (D-20261202-e9eb)", () => {
    const event = (e) => JSON.stringify({ v: 1, at: "2026-12-03T00:00:00Z", ...e });
    const store = [
      event({ id: "T-1", op: "add", list: "next", title: "New" }),
      event({ id: "T-2", op: "add", list: "queue", title: "Bug", detail: "it fails" }),
      event({ id: "T-3", op: "add", list: "backlog", title: "Wish" }),
      event({ id: "T-4", op: "add", list: "next", title: "Done" }),
      event({ id: "T-4", op: "close", reason: "shipped" }),
    ].join("\n");
    const dir = repo({ "a.py": SAFE, "HANDOFF.md": "# H\n\n## Next\n\n1. Old\n", ".shark/tasks.jsonl": `${store}\n` });
    assert.deepEqual(handoffFacts(loadProject(dir)), { path: "HANDOFF.md", next: ["New"], queue: 1, queued: ["Bug: it fails"], backlog: ["Wish"] });
    rmSync(join(dir, "HANDOFF.md"));
    assert.equal(handoffFacts(loadProject(dir)).path, ".shark/tasks.jsonl");
  });

  test("only top-level list items count", () => {
    const dir = repo({ "a.py": SAFE });
    write(dir, { "HANDOFF.md": "# H\n\n## Next\n\n1. x\n   - y\n\n## Queue\n\n- **one** the failure\n  - detail a\n  - detail b\n1. two\n   - sub\n     - deeper\n" });
    const facts = handoffFacts(loadProject(dir));
    assert.deepEqual([facts.next, facts.queued, facts.queue], [["x"], ["one the failure", "two"], 2]);
    assert.deepEqual(queuedIn("- a\n  - sub\n- b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("1. a\n   - sub\n2. b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("    - code\n"), []);
  });

  test("the top-level items of a list at two indents, with each mark", () => {
    assert.deepEqual(queuedIn(" - a\n- b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn(" 9. a\n10. b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("   - a\n  - b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("- a\u2028x\n- b\n"), ["a\u2028x", "b"]);
    assert.deepEqual(queuedIn("* a\n+ b\n- c\n2) d\n"), ["a", "b", "c", "d"]);
    assert.deepEqual(queuedIn("-\ta\n-      b\n  - sub\n"), ["a", "b"]);
  });

  test("a handoff file with CRLF line ends keeps its items, and its Queue costs points", () => {
    const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
    write(dir, { "HANDOFF.md": "# H\n\n## Next\n\n1. n\n\n## Queue\n\n- **a** fails\n- b fails\n\n## Backlog\n\n- c\n".replaceAll("\n", "\r\n") });
    const facts = handoffFacts(loadProject(dir));
    assert.deepEqual([facts.next, facts.queued, facts.queue, facts.backlog], [["n"], ["a fails", "b fails"], 2, ["c"]]);
    assert.equal(dimOf(main(["grade", "--force"], dir).grade, "known issues").score, 90);
  });

  test("a handoff file without a Backlog", () => {
    const dir = repo({ "a.py": SAFE });
    write(dir, { "HANDOFF.md": "# H\n\n## Queue\n\n- a\n" });
    assert.deepEqual(handoffFacts(loadProject(dir)).backlog, []);
    rmSync(join(dir, "HANDOFF.md"));
    assert.equal(handoffFacts(loadProject(dir)), null);
  });

  test("the Backlog never lowers the grade", () => {
    const known = (text) => {
      const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
      write(dir, { "HANDOFF.md": text });
      const g = main(["grade", "--force"], dir).grade;
      return { facts: handoffFacts(loadProject(dir)), grade: g.overall.grade, issues: dimOf(g, "known issues") };
    };
    const without = known("# H\n\n## Queue\n\n- **A defect** it fails\n");
    const withIt = known("# H\n\n## Queue\n\n- **A defect** it fails\n\n## Backlog\n\n- **A feature** the wish\n- **Another** wish\n");
    assert.deepEqual(withIt.facts.backlog, ["A feature the wish", "Another wish"]);
    assert.deepEqual([withIt.facts.queue, withIt.facts.queued], [without.facts.queue, without.facts.queued]);
    assert.deepEqual([withIt.grade, withIt.issues], [without.grade, without.issues]);
  });

  test("overall.limitedByNames names the limiting dimensions, also in a cached grade and the last grade", () => {
    const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
    write(dir, { "HANDOFF.md": `# H\n\n## Queue\n\n${"- a defect\n".repeat(6)}` });
    const fresh = main(["grade", "--force"], dir).grade;
    assert.deepEqual([fresh.overall.limitedBy, fresh.overall.limitedByNames], [["known issues C-"], ["known issues"]]);
    const cached = main(["grade"], dir).grade;
    assert.deepEqual([cached.cached, cached.overall.limitedByNames], [true, ["known issues"]]);
    assert.deepEqual(main(["grade", "--cached"], dir).grade.overall.limitedByNames, ["known issues"]);
  });

  test("a grade without a limit has no limitedByNames", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    assert.equal("limitedByNames" in main(["grade", "--force"], dir).grade.overall, false);
  });
});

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

const dimOf = (g, name) => g.dimensions.find((d) => d.name === name);
const withCrash = (run) => {
  process.env.FAKE_SAST_CRASH = "1";
  try {
    return run();
  } finally {
    delete process.env.FAKE_SAST_CRASH;
  }
};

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

// Owner decision of 2026-11-30: a review is stale when its inputs changed, and stale is computed, never marked.
describe("review: what is stale", () => {
  const status = (dir, base = "HEAD") => main(["review", "--status", "--base", base], dir);
  const changedRepo = (text = SAFE + "# ok\n") => {
    const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, "README.md": "x\n" });
    write(dir, { "src/q.py": text });
    return dir;
  };

  test("a changed file is stale until a review; the status runs no analyzer", () => {
    const dir = changedRepo();
    process.env.FAKE_SAST_CRASH = "1";
    try {
      assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
    } finally {
      delete process.env.FAKE_SAST_CRASH;
    }
    assert.equal(main(["review"], dir).code, 0);
    assert.deepEqual(status(dir).review.stale, []);
    write(dir, { "src/q.py": SAFE + "# again\n" });
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("a file that is not source, and a touch without an edit, make nothing stale", () => {
    const dir = changedRepo();
    main(["review"], dir);
    write(dir, { "README.md": "y\n", "src/q.py": SAFE + "# ok\n" });
    assert.deepEqual(status(dir).review.stale, []);
  });

  // D-20261201-0bd7: no cross-file staleness. Round 2 F4: a source folder in a row made each reviewed file stale.
  test("a source folder in a row is not a tool input", () => {
    const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, ...rows(`| \`arch:check\` | \`${NO_BREAKS}; true src\` | |\n`) });
    write(dir, { "src/q.py": SAFE + "# a\n", "src/r.py": SAFE + "# b\n" });
    assert.equal(main(["review"], dir).code, 0);
    write(dir, { "src/r.py": SAFE + "# c\n" });
    assert.deepEqual(status(dir).review.stale, ["src/r.py"]);
  });

  test("a commit of reviewed work keeps it reviewed", () => {
    const dir = changedRepo();
    const base = git(dir, "rev-parse", "HEAD");
    main(["review", "--base", base], dir);
    git(dir, "commit", "-qam", "work");
    assert.deepEqual(status(dir, base).review.stale, []);
  });

  test("the findings of the last review stay open until they are fixed or accepted", () => {
    const dir = changedRepo(UNSAFE);
    const r = main(["review"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /sql-string-concat/);
    const s = status(dir);
    assert.deepEqual([s.code, s.findings.length, s.findings[0].file, s.review.stale], [1, 1, "src/q.py", []]);
    main(["baseline", "allow", r.findings[0].fp, "--reason", "test"], dir);
    assert.deepEqual(status(dir).review.stale, ["src/q.py"], "an accepted finding is an input: the review runs again");
    assert.equal(main(["review"], dir).code, 0);
    assert.equal(status(dir).findings.length, 0);
  });

  test("a review against a newer base does not stand for an older base; an older one stands for a newer", () => {
    const dir = changedRepo(UNSAFE);
    const first = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-qam", "unsafe");
    write(dir, { "src/q.py": UNSAFE + "# later\n" });
    assert.equal(main(["review", "--base", "HEAD"], dir).code, 0, "the finding is older than HEAD");
    assert.deepEqual(status(dir, first).review.stale, ["src/q.py"]);
    assert.equal(main(["review", "--base", first], dir).code, 1);
    assert.deepEqual(status(dir, "HEAD").review.stale, []);
  });

  // Seen 2026-11-30: a second session's rescan (base HEAD) replaced the record of the review since an older commit.
  test("a later review against a newer base keeps the record, and the findings, of the older base", () => {
    const dir = changedRepo(UNSAFE);
    const first = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-qam", "unsafe");
    write(dir, { "src/q.py": UNSAFE + "# later\n" });
    assert.equal(main(["review", "--base", first], dir).code, 1);
    assert.equal(main(["review", "--base", "HEAD"], dir).code, 0);
    const s = status(dir, first);
    assert.deepEqual([s.review.stale, s.findings.length], [[], 1]);
  });

  // Eval regression of 2026-11-30: the stop review told the model what to do with its result; the review command did not.
  test("the output says what to do: fix or accept each finding; say not verified; nothing after a clean review", () => {
    const clean = changedRepo();
    assert.doesNotMatch(main(["review"], clean).text, /Fix each finding|in your report/);
    assert.match(withCrash(() => main(["review"], changedRepo())).text, /Write "code-health: not verified \(<reason>\)" in your report, in these words, then finish\./);
    const dir = changedRepo(UNSAFE);
    const r = main(["review"], dir);
    assert.match(r.text, /Fix each finding, or accept it on purpose with `node "[^"]+health\.mjs" baseline allow <id> --reason "<why>"`/);
    assert.match(r.text, /If the user gave this exact code, do not change it: name the open finding in your report and ask\./);
    assert.match(r.text, /name each accepted finding in your report/);
    assert.doesNotMatch(main(["diff"], dir).text, /Fix each finding/, "only the review ends the work");
  });

  test("a failed analyzer leaves the files stale and says not verified", () => {
    const dir = changedRepo();
    const r = withCrash(() => main(["review"], dir));
    assert.ok(r.notVerified.length > 0);
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("a changed row or budget makes the review stale; a missing arch:check row does not block it", () => {
    const dir = changedRepo();
    main(["review"], dir);
    write(dir, rows());
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("each run is in the event log, with the digest", () => {
    const dir = changedRepo(UNSAFE);
    main(["review"], dir);
    const log = readFileSync(join(dir, ".git/shark-health/events.log"), "utf8");
    assert.match(log, /"kind":"digest"[^\n]*src\/q\.py[^\n]*sec\/sql-string-concat/);
  });

  // Seen 2026-11-30: diff and review against a ref that does not exist printed nothing and exited 0: clean.
  test("a base that is not a commit is a usage error, never clean", () => {
    const dir = changedRepo(UNSAFE);
    for (const cmd of ["diff", "review"]) {
      const r = main([cmd, "--base", "no-such-ref"], dir);
      assert.equal(r.code, 2, cmd);
      assert.match(r.text, /no-such-ref/, cmd);
    }
  });

  test("the JSON output holds the files and the review state", () => {
    const dir = changedRepo();
    const out = JSON.parse(spawnSync("node", [SCRIPT, "review", "--json"], { cwd: dir, encoding: "utf8" }).stdout);
    assert.deepEqual([out.files, out.review.stale], [["src/q.py"], []]);
  });

  describe("the JSON status", () => {
    const statusOf = (dir, ...args) => JSON.parse(spawnSync("node", [SCRIPT, "review", "--json", ...args], { cwd: dir, encoding: "utf8" }).stdout).status;
    const changed = (text) => {
      const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, ...ARCH_OK });
      write(dir, { "src/q.py": text });
      return dir;
    };

    test("clean after a complete review with no finding", () => {
      assert.equal(statusOf(changed(SAFE + "# ok\n")), "clean");
    });

    test("stale when a changed file was not reviewed since its last edit", () => {
      assert.equal(statusOf(changed(SAFE + "# ok\n"), "--status"), "stale");
    });

    test("findings when the review found one", () => {
      assert.equal(statusOf(changed(UNSAFE)), "findings");
    });

    test("findings come before stale: an open finding and a file edited after the review", () => {
      const dir = changed(UNSAFE);
      main(["review"], dir);
      write(dir, { "src/r.py": SAFE + "# edit\n" });
      assert.equal(statusOf(dir, "--status"), "findings");
    });

    test("not-verified comes before stale: a crashed analyzer", () => {
      const dir = changed(SAFE + "# ok\n");
      process.env.FAKE_SAST_CRASH = "1";
      try {
        assert.equal(statusOf(dir), "not-verified");
      } finally {
        delete process.env.FAKE_SAST_CRASH;
      }
    });

    test("not-set-up when the project has no analyze row", () => {
      const dir = repo({ "src/q.py": SAFE }, { file: false });
      write(dir, { "src/q.py": SAFE + "# ok\n" });
      assert.equal(statusOf(dir), "not-set-up");
    });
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

// D-20261130-5803: before a commit the model must know that the tests ran on this code. Seen 2026-11-30: one record
// held the last run only, so a green run of one suite hid a red run of another, and an old run stood for new code.
describe("the test state of the code as it is now", () => {
  const red = "==== 1 failed, 9 passed in 1.0s ====";
  const green = "==== 10 passed in 1.0s ====";
  const state = (dir) => testState(loadProject(dir));

  test("no run, a green run, an edit after it", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(state(dir), "stale", "the project has a gate row, and no run yet");
    recordTestRun(dir, "pytest", green);
    assert.equal(state(dir), "green");
    write(dir, { "a.py": SAFE + "# edit\n" });
    assert.equal(state(dir), "stale");
  });

  test("a red run of one suite stays red after a green run of another; the same command green clears it", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest tests/a", red);
    recordTestRun(dir, "pytest tests/b", green);
    assert.equal(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)).failed, 1, "the grade reads the red run");
    recordTestRun(dir, "pytest tests/a", green);
    assert.equal(state(dir), "green");
  });

  test("an edit after a red run makes it stale, and a green run then is green", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest tests/a", red);
    write(dir, { "a.py": SAFE + "# fix\n" });
    assert.equal(state(dir), "stale");
    recordTestRun(dir, "pytest tests/b", green);
    assert.equal(state(dir), "green");
  });

  test("a commit, staging, and a text file change nothing; a new or a deleted source file does", () => {
    const dir = repo({ "a.py": SAFE, "b.py": SAFE });
    write(dir, { "a.py": SAFE + "# work\n" });
    recordTestRun(dir, "pytest", green);
    write(dir, { "README.md": "x\n" });
    git(dir, "add", "-A");
    assert.equal(state(dir), "green");
    git(dir, "commit", "-qm", "work");
    assert.equal(state(dir), "green");
    write(dir, { "new.py": SAFE });
    assert.equal(state(dir), "stale");
    rmSync(join(dir, "new.py"));
    assert.equal(state(dir), "green");
    rmSync(join(dir, "b.py"));
    assert.equal(state(dir), "stale");
  });

  test("a cut run: red when a failure is visible, else it does not count as a run", () => {
    const dir = repo({ "a.py": SAFE });
    recordTestRun(dir, "pytest | tail -1", "nothing\n");
    assert.equal(state(dir), "stale");
    recordTestRun(dir, "pytest | tail -2", "FAILED tests/x.py::t\n");
    assert.equal(state(dir), "red");
  });

  test("a project with no test row and no run has no test state", () => {
    const dir = repo({ "a.py": SAFE, "AGENTS.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `lint` | `x` | |\n" });
    assert.equal(state(dir), "none");
  });
});

// Seen 2026-11-30: the pane showed "1 failing test" while both suites passed. One command ran a suite red and then
// green (test first), the counts were added up, and no later green run with another text cleared it.
describe("test runs: one result for each step of a command", () => {
  const state = (dir) => testState(loadProject(dir));
  const bun = (pass, fail) => ` ${pass} pass\n ${fail} fail\n`;
  const node = (pass, fail) => `ℹ pass ${pass}\nℹ fail ${fail}\n`;
  const setup = () => {
    // No gate row here: with one, only a run of the gate counts (round 6).
    const dir = repo({ "a.py": SAFE, "mods/m/x.ts": "export const x = 1;\n", "hooks/h.test.mjs": "//\n" });
    write(dir, { "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") });
    return dir;
  };

  test("the same step two times: the last run counts", () => {
    const dir = setup();
    recordTestRun(dir, "(cd mods/m && claude plugin test . 2>&1 | grep pass)\npython3 - <<'E'\nx\nE\ncd mods/m && claude plugin test . 2>&1 | grep pass; npx tsc", bun(80, 1) + bun(101, 0));
    assert.equal(state(dir), "green");
    assert.deepEqual([lastTestRun(loadProject(dir)).passed, lastTestRun(loadProject(dir)).failed], [101, 0]);
  });

  // Seen 2026-11-30: red, green, and a third run whose `grep` hid its summary gave "226 pass, 2 fail".
  test("the same step three times, one summary hidden: the last summary counts", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . | grep pass; claude plugin test . | grep pass; claude plugin test . | grep -A12 '(fail)'", bun(112, 2) + bun(114, 0));
    assert.deepEqual([state(dir), lastTestRun(loadProject(dir)).passed, lastTestRun(loadProject(dir)).failed], ["green", 114, 0]);
  });

  test("the same step three times, the last summary is red: red", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . ; claude plugin test . ; claude plugin test . > out.txt", bun(114, 0) + bun(112, 2));
    assert.equal(state(dir), "red");
  });

  test("green and then red in one command is red", () => {
    const dir = setup();
    recordTestRun(dir, "claude plugin test . ; claude plugin test .", bun(5, 0) + bun(4, 1));
    assert.equal(state(dir), "red");
  });

  test("two suites in one command: each has its own counts, and one red is red", () => {
    const dir = setup();
    recordTestRun(dir, "node --test hooks/*.test.mjs 2>&1 | grep -E pass; (cd mods/m && claude plugin test . | tail -2)", node(9, 0) + bun(4, 1));
    assert.equal(state(dir), "red");
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "green", "other text, the same step in the same folder");
  });

  test("the same step in another folder does not clear it", () => {
    const dir = setup();
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(4, 1));
    recordTestRun(dir, "claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "red");
  });

  test("a green run of a whole folder or of everything clears a red run of one file", () => {
    for (const wide of ["node --test hooks/*.test.mjs skills/x/*.test.mjs", "node --test"]) {
      const dir = setup();
      recordTestRun(dir, "node --test --test-name-pattern 'one' hooks/h.test.mjs", node(0, 1));
      recordTestRun(dir, wide, node(9, 0));
      assert.equal(state(dir), "green", wide);
    }
  });

  test("a green run of one file, or with a name filter, does not clear a wider red run", () => {
    for (const small of ["node --test hooks/h.test.mjs", "node --test --test-name-pattern one hooks/*.test.mjs", "node --test other/*.test.mjs"]) {
      const dir = setup();
      recordTestRun(dir, "node --test hooks/*.test.mjs", node(8, 1));
      recordTestRun(dir, small, node(1, 0));
      assert.equal(state(dir), "red", small);
    }
  });

  test("a loop can run several suites in one step: the counts are added up, so a red one is never lost", () => {
    const dir = setup();
    recordTestRun(dir, "for i in 1 2; do node --test hooks/*.test.mjs | grep -E pass; done", node(8, 1) + node(9, 0));
    assert.equal(state(dir), "red");
  });

  test("more summaries than different steps: they are added up, so a red one is never lost", () => {
    const dir = setup();
    recordTestRun(dir, "node --test a.test.mjs; node --test b.test.mjs", node(1, 1) + node(2, 0) + node(3, 0));
    assert.equal(state(dir), "red");
  });

  test("one of two steps lost its summary: that step is not counted, the other is", () => {
    const dir = setup();
    recordTestRun(dir, "node --test hooks/*.test.mjs > out.txt; claude plugin test . | tail -2", bun(5, 0));
    assert.equal(state(dir), "green");
    assert.equal(lastTestRun(loadProject(dir)).passed, 5);
  });

  test("the folder of the shell after the command gives the same step", () => {
    const dir = setup();
    recordTestRun(dir, "cd mods/m && claude plugin test .", bun(4, 1));
    recordTestRun(join(dir, "mods/m"), "cd mods/m && claude plugin test .", bun(5, 0));
    assert.equal(state(dir), "green");
  });
});

// Round 2 of the one-owner plan: the pane decided the gate status from the tool's error flag, so `test | tail` was a
// green gate next to a red tests row. The kit decides it from the counts, else from the exit code when it is the test's.
describe("test runs: the exit code", () => {
  const state = (dir) => testState(loadProject(dir));
  const rowed = () => repo({ "a.py": SAFE, "AGENTS.local.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `gate:fast` | `make fast` | |\n| `test-db:copy` | `createdb x` | |\n" });
  const run = (dir, command, exit, output = "ok\n") => recordTestRun(dir, command, output, { exit });

  test("a gate that prints no summary is green on exit 0 and red on another", () => {
    const dir = rowed();
    run(dir, "cd . && make fast", "ok");
    assert.equal(state(dir), "green");
    run(dir, "make fast", "failed", "boom\n");
    assert.equal(state(dir), "red");
    assert.match(main(["grade"], dir).grade.overall?.cappedBy?.join() ?? "failing tests", /failing tests/);
  });

  test("the exit code of a pipe, a list or a group is not the test's", () => {
    for (const command of ["make fast | tail -3", "make fast; echo done", "make fast || true", "(make fast) && echo x | cat", "make fast &", "make fast\necho x"]) {
      const dir = rowed();
      run(dir, command, "ok");
      assert.equal(state(dir), "stale", command);
    }
  });

  test("a failed exit with a green summary is red: a crash after the tests, a coverage limit", () => {
    const dir = rowed();
    run(dir, "pytest", "failed", "==== 3 passed in 0.1s ====\nFAIL Required test coverage of 90% not reached\n");
    assert.equal(state(dir), "red");
  });

  test("a failed command with more steps does not say which one failed: the counts stand", () => {
    const dir = rowed();
    write(dir, { "AGENTS.md": agents().replace(/.*gate:fast.*\n/, ""), "AGENTS.local.md": "" });
    run(dir, "pytest && npm run lint", "failed", "==== 3 passed in 0.1s ====\n");
    assert.equal(state(dir), "green");
  });

  test("no exit (a background run, an interrupt): a run without a summary does not count", () => {
    const dir = rowed();
    run(dir, "make fast", null);
    assert.equal(state(dir), "stale");
  });

  test("a row that is not a gate or a test is no test run", () => {
    const dir = rowed();
    assert.equal(run(dir, "createdb x", "ok"), null);
  });

  // Seen 2026-11-30: a pane test of 2 s was recorded with 59 s, the time of the whole call.
  test("the time of a run is the runner's own time, not the time of the whole command", () => {
    const ms = (command, output) => {
      const dir = rowed();
      return recordTestRun(dir, command, output, { exit: "ok", ms: 59000 }).ms;
    };
    assert.equal(ms("npx tsc --noEmit && claude plugin test .", " 5 pass\n 0 fail\nRan 5 tests across 1 files. [2.10s]\n"), 2100);
    assert.equal(ms("npx tsc; node --test a.test.mjs", "ℹ pass 5\nℹ fail 0\nℹ duration_ms 213.6\n"), 214);
    assert.equal(ms("npx tsc; node --test a.test.mjs", "# pass 5\n# fail 0\n# duration_ms 50\n"), 50);
    assert.equal(ms("ruff check && pytest", "==== 3 passed in 1.20s ====\n"), 1200);
    assert.equal(ms("npx tsc; vitest run", "      Tests  3 passed (3)\n   Duration  812ms (transform 1ms)\n"), 812);
    assert.equal(ms("npx tsc; jest", "Tests:       3 passed, 3 total\nTime:        1.5 s, estimated 2 s\n"), 1500);
    assert.equal(ms("node --test a.test.mjs; node --test a.test.mjs", "ℹ pass 5\nℹ fail 0\nℹ duration_ms 100\nℹ pass 5\nℹ fail 0\nℹ duration_ms 200\n"), 200);
  });

  test("a run that prints no time has the command's time only when it is the only step", () => {
    const ms = (command) => recordTestRun(rowed(), command, "ok\n", { exit: "ok", ms: 59000 }).ms;
    assert.equal(ms("cd . && make fast | tail -3"), 59000);
    assert.equal(ms("npm ci && make fast"), undefined);
  });

  test("the grade carries the state, the time and the command for the pane", () => {
    const dir = rowed();
    recordTestRun(dir, "make fast", "ok\n", { exit: "ok", ms: 1234 });
    const tests = () => main(["grade"], dir).grade.tests;
    assert.deepEqual([tests().command, tests().state, tests().ms], ["gate:fast", "green", 1234]);
    write(dir, { "a.py": SAFE + "# x\n" });
    assert.equal(tests().state, "stale");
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

// Seen 2026-11-30: a green run in a scratch clone counted for this repository, and the commit gate reads the state.
describe("test runs: the repository of the run", () => {
  const green = "==== 3 passed in 0.1s ====";
  const state = (dir) => testState(loadProject(dir));
  const two = () => [repo({ "a.py": SAFE, "sub/b.py": SAFE }), repo({ "a.py": SAFE })];

  test("a run in another repository counts there, and not here", () => {
    const [here, there] = two();
    recordTestRun(here, `cd ${there} && pytest`, green);
    assert.deepEqual([state(here), state(there)], ["stale", "green"]);
  });

  test("a run in a subfolder counts here; a nested checkout is another repository", () => {
    const [here] = two();
    recordTestRun(here, "cd sub && pytest", green);
    assert.equal(state(here), "green");
    const [other] = two();
    mkdirSync(join(other, "nested"));
    git(join(other, "nested"), "init", "-q");
    recordTestRun(other, "cd nested && pytest", green);
    assert.equal(state(other), "stale");
  });

  test("a folder that is not known (a variable, a command, home, or gone) counts nowhere", () => {
    for (const target of ['"$C/repo"', "$DIR", "$(mktemp -d)", "~/x", "no-such-folder"]) {
      const [here] = two();
      recordTestRun(here, `cd ${target} && pytest`, green);
      assert.equal(state(here), "stale", target);
    }
  });

  test("one command with a run here and a run there: each counts in its own repository", () => {
    const [here, there] = two();
    recordTestRun(here, `pytest; cd ${there} && pytest`, `${green}\n==== 1 failed in 0.1s ====`);
    assert.deepEqual([state(here), state(there)], ["green", "red"]);
  });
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

// Found 2026-11-30: a Lizard output that could not be read became an empty list, so quality said "no functions found".
test("a Lizard output that cannot be read is a failed check, never an empty one", () => {
  const dir = repo({ "a.py": SAFE, "bad.txt": "NLOC,CCN,token,PARAM,length,location\nbroken row\n", "lizard.sh": "cat bad.txt\n", ...rows("| `analyze:full` | `sh lizard.sh` | |\n") });
  const g = main(["grade", "--force"], dir).grade;
  assert.equal(dimOf(g, "quality").grade, null);
  assert.ok(g.notVerified.some((x) => /could not be read/.test(x)), g.notVerified.join());
});

// Review 0.4.0, lane 2, F1: a run whose output shows errors was green.
describe("a run with errors and no failed test", () => {
  const state = (dir) => testState(loadProject(dir));
  const plain = () => repo({ "a.py": SAFE, "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") });

  test("files that did not load, errors and cancelled tests are red", () => {
    for (const [command, output] of [
      ["pytest 2>&1 | tail -5", "==== 3 passed, 2 errors in 0.50s ====\n"],
      ["npx jest 2>&1 | tail -20", "Test Suites: 1 failed, 1 passed, 2 total\nTests:       5 passed, 5 total\n"],
      ["go test -v ./... 2>&1 | tail -20", "--- PASS: TestA (0.00s)\nok  \tx/a\t0.1s\nFAIL\tx/b [build failed]\nFAIL\n"],
    ]) {
      const dir = plain();
      recordTestRun(dir, command, output, { exit: "ok" });
      assert.equal(state(dir), "red", command);
    }
  });

  test("a real node run with a cancelled test is red", () => {
    const dir = plain();
    write(dir, { "a.test.mjs": "import { test } from 'node:test';\ntest('ok', () => {});\ntest('slow', { timeout: 50 }, () => new Promise((r) => setTimeout(r, 400)));\n" });
    const r = spawnSync("sh", ["-c", "node --test 2>&1 | tail -30"], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.match(r.stdout, /cancelled 1/);
    recordTestRun(dir, "node --test 2>&1 | tail -30", r.stdout, { exit: "ok" });
    assert.equal(state(dir), "red");
  });

  test("a staged part whose run does not count is not green", () => {
    const dir = plain();
    const project = loadProject(dir);
    const staged = (command, output) => recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: 0, dir });
    assert.equal(staged("pytest | tail -1", "cut\n"), "partial");
    assert.equal(staged("pytest | tail -1", "==== 3 passed in 0.1s ====\n"), "green");
  });
});

// Review 0.4.0, lane 2, F2 (D-20261201-53a2): a lint part of a gate row counted as a run of the gate.
describe("a part of a gate row", () => {
  const state = (dir) => testState(loadProject(dir));
  const gate = (row, key = "gate:fast") => repo({ "a.py": SAFE, "AGENTS.md": `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`${key}\` | ${row} | |\n` });
  const README_ROW = "`pnpm lint && pnpm tsc --noEmit && vitest run`";
  const afterRun = (row, command, output = "ok\n", key = undefined) => {
    const dir = gate(row, key);
    recordTestRun(dir, command, output, { exit: "ok" });
    return state(dir);
  };
  const staged = (row, command, output = "ok\n") => {
    const dir = gate(row);
    const project = loadProject(dir);
    return recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: 0, dir });
  };

  test("a part that is no runner and prints no summary does not make the code tested", () => {
    assert.equal(afterRun(README_ROW, "pnpm lint"), "stale");
    assert.equal(afterRun(README_ROW, "pnpm lint && pnpm tsc --noEmit"), "stale");
    assert.equal(afterRun("`./lint.sh` and `./unit.sh`", "./lint.sh"), "stale");
    assert.equal(afterRun("`pnpm lint && vitest run`", "pnpm lint", "ok\n", "test"), "stale", "a test row, in a project without a gate row");
    assert.equal(staged(README_ROW, "pnpm lint"), "partial");
  });

  test("a part that is a known runner or prints a summary does", () => {
    assert.equal(afterRun(README_ROW, "vitest run"), "green");
    assert.equal(afterRun("`pnpm lint && pnpm vitest run`", "pnpm vitest run", " Test Files  1 passed (1)\n      Tests  3 passed (3)\n"), "green");
    assert.equal(staged(README_ROW, "vitest run"), "green");
  });

  test("the whole row in one command always does", () => {
    assert.equal(afterRun(README_ROW, "pnpm lint && pnpm tsc --noEmit && vitest run"), "green");
    assert.equal(afterRun("`./lint.sh && ./unit.sh`", "./lint.sh && ./unit.sh"), "green");
    assert.equal(staged("`./lint.sh && ./unit.sh`", "./lint.sh && ./unit.sh"), "green");
    assert.equal(afterRun("`./gate.sh`", "./gate.sh"), "green", "a row of one command");
    assert.equal(afterRun("`cd . && ./gate.sh`", "cd . && ./gate.sh"), "green", "a folder is no part");
    assert.equal(afterRun("`uv run ./lint.sh && CI=1 ./unit.sh`", "uv run ./lint.sh && CI=1 ./unit.sh"), "green");
  });

  test("a part that fails is red", () => {
    const dir = gate(README_ROW);
    recordTestRun(dir, "pnpm lint", "boom\n", { exit: "failed" });
    assert.equal(state(dir), "red");
  });

  test("a green part does not clear a red run of another part", () => {
    const dir = gate("`./lint.sh && ./unit.sh`");
    recordTestRun(dir, "./unit.sh", "boom\n", { exit: "failed" });
    recordTestRun(dir, "./lint.sh", "ok\n", { exit: "ok" });
    assert.equal(state(dir), "red");
  });

  test("a command that only starts with the text of a row is not the row", () => {
    assert.equal(afterRun("`npm run test`", "npm run test:unit"), "stale");
    assert.equal(afterRun("`make test`", "make test-lint"), "stale");
    assert.equal(afterRun("`make test`", "make test V=1"), "green");
    assert.equal(afterRun("`make test PATHS=<paths>`", "make test PATHS=src"), "green");
  });
});

// Review 0.4.0, lane 2, F3 (D-20261201-4745).
describe("a run of a part, or of no test, and a red run", () => {
  const state = (dir) => testState(loadProject(dir));
  const redRepo = (command, dir = repo({ "a.py": SAFE, "AGENTS.md": agents().replace(/.*gate:fast.*\n/, "") })) => {
    recordTestRun(dir, command, "x\n", { exit: "failed" });
    assert.equal(state(dir), "red");
    return dir;
  };

  test("it does not clear the red run", () => {
    for (const [red, green, output] of [
      ["npx jest", "npx jest --testPathPattern=invoice", "Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\n"],
      ["pytest", "pytest --collect-only -q", "12 tests collected in 0.01s\n"],
      ["cargo test", "cargo test --package=core", "test result: ok. 2 passed; 0 failed\n"],
      ["npm test", "npm test --workspace=packages/a", "Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\n"],
      ["pytest", "pytest --ignore=tests/broken", "==== 3 passed in 0.1s ====\n"],
      ["pytest", "pytest --version", "pytest 8\n"],
      ["node --test a.test.mjs", "node --test", "ℹ pass 0\nℹ fail 0\n"],
    ]) {
      const dir = redRepo(red);
      recordTestRun(dir, green, output, { exit: "ok" });
      assert.equal(state(dir), "red", green);
    }
  });

  test("a run with the same text clears it only when it says something", () => {
    const dir = redRepo("pytest --runslow");
    recordTestRun(dir, "pytest --runslow | tail -1", "cut\n", { exit: "ok" });
    assert.equal(state(dir), "red", "the output was cut");
    recordTestRun(dir, "pytest --runslow", "==== 3 passed in 0.1s ====\n", { exit: "ok" });
    assert.equal(state(dir), "green");
  });

  test("--help with text that looks like a summary is no run of the project", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(recordTestRun(dir, "cargo test --help", "ℹ pass 1\nℹ fail 0\n", { exit: "ok", ms: 20 }), null);
    assert.equal(lastTestRun(loadProject(dir)), null);
    assert.equal(state(dir), "stale");
  });
});

// D-20261201-86b1: with the whole change staged, a green verify-staged run was ignored and the gate said stale.
// D-20261201-dfbb adds `coverage` to the state of the staged part.
describe("the staged part is the whole change", () => {
  const VERIFY = fileURLToPath(new URL("../../commit-blocks/scripts/verify-staged.mjs", import.meta.url));
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
  const staged = (dir) => stagedTestState(loadProject(dir));
  const verify = (dir) => spawnSync("node", [VERIFY, "node --test"], { cwd: dir, encoding: "utf8", env });
  const work = () => {
    const dir = repo({ "a.test.mjs": "import { test } from 'node:test';\ntest('a', () => {});\n", "AGENTS.md": agents().replace("pytest", "node --test") });
    write(dir, { "b.mjs": "export const b = 1;\n" });
    git(dir, "add", "-A");
    return dir;
  };

  test("a green run on it makes it green; an edit after it does not", () => {
    const dir = work();
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
    assert.equal(verify(dir).status, 0);
    assert.deepEqual(staged(dir), { state: "green", isPart: false, coverage: "whole" });
    write(dir, { "b.mjs": "export const b = 2;\n" });
    git(dir, "add", "-A");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
  });

  test("a red run in the working folder on the same code stays red", () => {
    const dir = work();
    verify(dir);
    recordTestRun(dir, "node --test", "ℹ pass 1\nℹ fail 1\n");
    assert.deepEqual(staged(dir), { state: "red", isPart: false, coverage: null });
  });

  test("a part run, or a run that is not green, changes nothing", () => {
    const dir = work();
    const project = loadProject(dir);
    const record = (command, output, exit) => recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit, dir });
    assert.equal(record("pytest", "==== 1 passed in 0.1s ====\n", 0), "partial");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
    assert.equal(record("node --test", "boom\n", 1), "red");
    assert.deepEqual(staged(dir), { state: "stale", isPart: false, coverage: null });
  });
});

// Architecture report of round 2, sections 2.3 and 9: the rows T1 to T26 and G1a to G1c.
describe("what a test run covers", () => {
  const PY = "==== 3 passed in 0.10s ====\n";
  const PY_RED = "==== 2 failed, 1 passed in 0.10s ====\n";
  const VITEST = " Test Files  1 passed (1)\n      Tests  3 passed (3)\n";
  const NODE = "ℹ pass 3\nℹ fail 0\n";
  const project = (...rowList) => {
    const table = rowList.map(([key, command]) => `| \`${key}\` | \`${command}\` | |\n`).join("");
    return repo({ "a.py": SAFE, "AGENTS.md": `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n${table}` });
  };
  const gate = (command) => project(["gate:fast", command]);
  const state = (dir) => testState(loadProject(dir));
  const coverage = (dir) => testCoverage(loadProject(dir));
  const both = (dir) => [state(dir), coverage(dir)];
  const ok = (dir, command, output = PY) => recordTestRun(dir, command, output, { exit: "ok" });
  const fail = (dir, command, output = PY_RED) => recordTestRun(dir, command, output, { exit: "failed" });
  const recordFile = (dir) => join(dir, ".git/shark-health/tests.json");

  describe("T1: a green run of one quoted path does not clear another", () => {
    for (const [red, green, output] of [
      ["pytest 'tests/test_a.py::test_x[1]'", "pytest 'tests/test_b.py::test_y'", PY],
      ['npx vitest run "src/b.test.ts"', 'npx vitest run "src/a.test.ts"', VITEST],
      ["node --test 'a/**/*.test.mjs'", "node --test 'b/**/*.test.mjs'", NODE],
    ])
      test(red, () => {
        const dir = project();
        fail(dir, red, "x\n");
        ok(dir, green, output);
        assert.equal(state(dir), "red");
      });
    test("a green quoted file clears a red test in it", () => {
      const dir = project();
      fail(dir, "pytest 'tests/a.py::t[1]'");
      ok(dir, "pytest 'tests/a.py'");
      assert.equal(state(dir), "green");
    });
  });

  test("T2: a name that only starts with test is no runner", () => {
    for (const command of ["make testdata", "make checksum", "npm run testbed:up", "yarn testcontainers"]) {
      const dir = project();
      assert.equal(ok(dir, command, "done\n"), null, command);
      assert.equal(state(dir), "none", command);
    }
  });

  test("T3: a suffixed part of a row counts only with a summary (D-20261201-4efe)", () => {
    for (const [row, part] of [["make check-format && make test", "make check-format"], ["npm run test:types && npm run test:unit", "npm run test:types"]]) {
      const dir = gate(row);
      ok(dir, part, "ok\n");
      assert.equal(state(dir), "stale", part);
      ok(dir, part, NODE);
      assert.equal(state(dir), "green", `${part} with a summary`);
      const whole = gate(row);
      ok(whole, row, "ok\n");
      assert.equal(state(whole), "green", row);
    }
  });

  test("T4: a failure with no test result is cleared by the whole gate (D-20261201-afc1)", () => {
    for (const [row, bad, output, good] of [
      ["npm test", "npm test -- --watchAll=false", "CACError: Unknown option `--watchAll`\n", VITEST],
      ["pytest", "pytest --timeout=60", "error: unrecognized arguments: --timeout=60\n", PY],
      ["npx vitest run", "npx vitest run --threads=false", "CACError: Unknown option `--threads`\n", VITEST],
    ]) {
      const dir = gate(row);
      fail(dir, bad, output);
      assert.equal(state(dir), "red", bad);
      ok(dir, row, good);
      assert.deepEqual(both(dir), ["green", "whole"], bad);
    }
  });

  test("T4: a run of a part does not clear a failure with no test result", () => {
    const dir = gate("pytest");
    fail(dir, "pytest --timeout=60", "error: unrecognized arguments\n");
    ok(dir, "pytest tests/a.py");
    assert.equal(state(dir), "red");
  });

  test("T5: a red run with counts and an unknown flag needs the same text (D-20261201-4745)", () => {
    const dir = gate("pytest");
    fail(dir, "pytest --runslow");
    ok(dir, "pytest");
    assert.equal(state(dir), "red");
    ok(dir, "pytest --runslow");
    assert.equal(state(dir), "green");
  });

  test("T6: the same idle command clears its own red run", () => {
    const dir = project();
    const build = "go test -c -o /tmp/x ./pkg";
    fail(dir, build, "boom\n");
    assert.equal(state(dir), "red");
    ok(dir, build, "");
    assert.notEqual(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)), null, "the grade shows no failing run");
  });

  test("T6: an idle run clears no other red run, and the grade still shows that one", () => {
    const dir = project();
    fail(dir, "pytest");
    fail(dir, "go test -c ./pkg", "boom\n");
    ok(dir, "go test -c ./pkg", "");
    assert.equal(state(dir), "red");
    assert.equal(lastTestRun(loadProject(dir)).command, "pytest");
  });

  // D-20261201-dfbb: green stays green for a narrowed run; only the coverage says that it is partial.
  test("T7: a narrowed green run is green and partial", () => {
    for (const row of [null, "pytest"])
      for (const command of ["pytest -k one", "pytest tests/test_a.py", "pytest 'tests/test_a.py'"]) {
        const dir = row ? gate(row) : project();
        ok(dir, command);
        assert.deepEqual(both(dir), ["green", "partial"], `${command} with row ${row}`);
      }
    for (const row of [null, "npm test"]) {
      const dir = row ? gate(row) : project();
      ok(dir, "npm test -- -t one", VITEST);
      assert.deepEqual(both(dir), ["green", "partial"], `npm with row ${row}`);
    }
  });

  test("T7: a narrowed green run without a path clears no red run of the rest", () => {
    const dir = gate("pytest");
    fail(dir, "pytest tests/a.py");
    ok(dir, "pytest -k one");
    assert.equal(state(dir), "red");
  });

  test("T8: harmless flags keep a run whole", () => {
    const dir = gate("pytest");
    ok(dir, "pytest -q");
    assert.deepEqual(both(dir), ["green", "whole"]);
    const bare = project();
    ok(bare, "npx vitest run --coverage", VITEST);
    assert.deepEqual(both(bare), ["green", "whole"]);
  });

  test("T8: the paths and the filters of a row belong to the row", () => {
    for (const row of ['pytest -m "not integration" tests', "node --test hooks/*.test.mjs", "cd . && uv run pytest", "CI=1 X=2 pytest"]) {
      const dir = gate(row);
      ok(dir, row, row.startsWith("node") ? NODE : PY);
      assert.deepEqual(both(dir), ["green", "whole"], row);
    }
  });

  test("a red run of more paths than the row stays red after the row", () => {
    const dir = gate("node --test hooks/*.test.mjs");
    fail(dir, "node --test hooks/*.test.mjs skills/x.test.mjs", "ℹ pass 1\nℹ fail 1\n");
    ok(dir, "node --test hooks/*.test.mjs", NODE);
    assert.equal(state(dir), "red");
  });

  test("T9: a known runner that is a part of the row counts (D-20261201-53a2)", () => {
    const dir = gate("make lint && pytest");
    ok(dir, "pytest");
    assert.equal(state(dir), "green");
  });

  test("T10: the whole row in one command counts", () => {
    const dir = gate("make lint && pytest");
    ok(dir, "make lint && pytest");
    assert.deepEqual(both(dir), ["green", "whole"]);
  });

  test("T11: an env assignment that can narrow is unknown", () => {
    const dir = project();
    fail(dir, "pytest");
    ok(dir, "PYTEST_ADDOPTS=--co pytest");
    assert.equal(state(dir), "red");
    const alone = project();
    ok(alone, "PYTEST_ADDOPTS=--co pytest");
    assert.deepEqual(both(alone), ["green", "partial"]);
  });

  test("T12: CI and NODE_ENV change no scope", () => {
    for (const env of ["CI=1", "NODE_ENV=test TZ=UTC", 'LANG="C x"']) {
      const dir = gate("npm test");
      fail(dir, "npm test", "FAIL src/a.test.ts\n");
      ok(dir, `${env} npm test`, VITEST);
      assert.deepEqual(both(dir), ["green", "whole"], env);
    }
  });

  test("T13: the whole run clears a red part", () => {
    const dir = project();
    fail(dir, "pytest tests/a.py");
    ok(dir, "pytest");
    assert.deepEqual(both(dir), ["green", "whole"]);
  });

  test("T14: a green folder clears a red file in it (D-20261201-dfbb)", () => {
    for (const folder of ["tests/", "tests"]) {
      const dir = project();
      fail(dir, "pytest tests/a.py");
      ok(dir, `pytest ${folder}`);
      assert.deepEqual(both(dir), ["green", "partial"], folder);
    }
  });

  describe("T15: a run of 0 tests is not green (D-20261201-7580)", () => {
    const NONE = "ℹ pass 0\nℹ fail 0\n";
    test("a gate row", () => {
      const dir = gate("node --test");
      ok(dir, "node --test", NONE);
      assert.deepEqual(both(dir), ["stale", null]);
    });
    test("a gate row with a lint part: the lint does not stand for the tests", () => {
      const dir = gate("make lint && node --test");
      ok(dir, "make lint && node --test", NONE);
      assert.deepEqual(both(dir), ["stale", null]);
    });
    test("a staged part", () => {
      const dir = gate("node --test");
      const here = loadProject(dir);
      const state = recordStagedRun(here, { code: stagedFingerprint(here), command: "node --test", output: NONE, exit: 0, dir });
      assert.equal(state, "partial");
      assert.equal(stagedTestState(here).state, "stale");
    });
  });

  test("T16: an old record without scope reads as partial", () => {
    const dir = gate("pytest");
    ok(dir, "pytest");
    const record = JSON.parse(readFileSync(recordFile(dir), "utf8"));
    for (const run of Object.values(record.runs)) delete run.scope;
    writeFileSync(recordFile(dir), JSON.stringify(record));
    assert.deepEqual(both(dir), ["green", "partial"]);
  });

  test("T17: pnpm and yarn give flags after test to the script", () => {
    for (const tool of ["pnpm", "yarn"]) {
      const dir = gate(`${tool} test`);
      ok(dir, `${tool} test -v`, VITEST);
      assert.equal(state(dir), "green", tool);
      fail(dir, `${tool} test -v`, "FAIL src/a.test.ts\n");
      ok(dir, `${tool} test -v`, VITEST);
      assert.equal(state(dir), "green", `${tool} again`);
    }
  });

  describe("a row with a placeholder", () => {
    const scoped = () => project(["gate:scoped", "pytest <paths>"]);
    test("T18: a scoped run of other paths does not clear a red one", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests/b.py");
      assert.equal(state(dir), "red");
    });
    test("T19: quoted scoped paths are compared as paths", () => {
      const dir = scoped();
      fail(dir, "pytest 'tests/a/**'");
      ok(dir, "pytest 'tests/b/**'");
      assert.equal(state(dir), "red");
    });
    test("T20: the same scoped run clears itself", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests/a.py");
      assert.deepEqual(both(dir), ["green", "partial"]);
    });
    test("T21: a scoped run of the folder clears a file in it", () => {
      const dir = scoped();
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest tests");
      assert.deepEqual(both(dir), ["green", "partial"]);
    });
    test("T22: an open row value is a path, not the whole row", () => {
      for (const [row, a, b] of [["make test-<pkg>", "make test-a", "make test-b"], ["./t.sh PATHS=<paths>", "./t.sh PATHS=a", "./t.sh PATHS=b"], ["./t.sh 'x'/<p>", "./t.sh x/a", "./t.sh x/b"]]) {
        const dir = project(["gate:pkg", row]);
        fail(dir, a, "boom\n");
        ok(dir, b, "ok\n");
        assert.equal(state(dir), "red", row);
        ok(dir, a, "ok\n");
        assert.deepEqual(both(dir), ["green", "partial"], row);
      }
    });
    test("T22b: the whole gate and a scoped run of the same runner", () => {
      const dir = project(["gate:fast", "pytest"], ["gate:scoped", "pytest <paths>"]);
      fail(dir, "pytest tests/a.py");
      ok(dir, "pytest");
      assert.deepEqual(both(dir), ["green", "whole"]);
    });
  });

  describe("the row of a step is the longest row that the step starts with", () => {
    const FAST = ["gate:fast", "npx vitest run"];
    const E2E = ["gate:e2e", "npx vitest run --config e2e.config.ts"];
    for (const rows of [[FAST, E2E], [E2E, FAST]])
      test(`a red e2e run is not cleared by the fast run (${rows[0][0]} first)`, () => {
        const dir = project(...rows);
        fail(dir, E2E[1], "boom\n");
        assert.equal(state(dir), "red");
        ok(dir, FAST[1], VITEST);
        assert.equal(state(dir), "red");
        ok(dir, E2E[1], VITEST);
        assert.equal(state(dir), "green");
      });

    test("a second row with the same start is whole", () => {
      const dir = project(["gate:fast", "pytest"], ["gate:slow", "pytest --runslow"]);
      ok(dir, "pytest --runslow");
      assert.deepEqual(both(dir), ["green", "whole"]);
    });
  });

  describe("a red cargo or mocha run with a result is not cleared by the whole row", () => {
    for (const [row, red, output, green] of [
      ["cargo test", "cargo test --all-features", "test result: FAILED. 1 passed; 1 failed; 0 ignored\n", "test result: ok. 2 passed; 0 failed; 0 ignored\n"],
      ["mocha", "mocha --config slow.json", "  3 passing (12ms)\n  1 failing\n", "  4 passing (3ms)\n"],
    ])
      test(red, () => {
        const dir = gate(row);
        fail(dir, red, output);
        ok(dir, row, green);
        assert.equal(state(dir), "red");
      });
  });

  describe("a whole row clears no other row, folder, environment or narrowed run", () => {
    const stays = (red, redOutput, green, row = "pytest") => {
      const dir = gate(row);
      write(dir, { "sub/.keep": "", "pkg/.keep": "" });
      fail(dir, red, redOutput);
      ok(dir, green);
      assert.equal(state(dir), "red", red);
    };

    test("a failure with no result in another folder or of another runner stays red", () => {
      stays("cd sub && pytest --bogus", "error: bad\n", "pytest");
      stays("npm test", "error: bad\n", "pytest");
    });

    test("a failure with a result and an environment or a flag that is not known stays red", () => {
      stays("DB=x pytest tests/a.py", PY_RED, "pytest");
      stays("pytest --bogus", PY_RED, "pytest");
    });

    test("a green run of some of the tests clears no failure of all of them", () => {
      stays("pytest", PY_RED, "pytest tests/a.py");
    });

    test("a failure with no result that is no run of the row stays red, also with the words of the row", () => {
      for (const red of ["DB=x pytest -q tests --bogus", "pytest -m e2e tests"]) stays(red, "error: bad\n", "pytest tests", "pytest tests");
    });

    const F1 = [
      [["cargo test --lib", "cargo test"], "cargo test", "test result: FAILED. 0 passed; 1 failed; 0 ignored\n", "cargo test --lib", "test result: ok. 2 passed; 0 failed; 0 ignored\n"],
      [["npx mocha test/unit", "npx mocha test/integration"], "npx mocha test/integration", "  3 passing (12ms)\n  1 failing\n", "npx mocha test/unit", "  4 passing (3ms)\n"],
      [["pytest -q tests/unit", "pytest -q tests/integration"], "pytest -q tests/integration", "boom\n", "pytest -q tests/unit", PY],
      [["npx vitest run", "npx vitest run --config e2e.config.ts"], "npx vitest run --config e2e.config.ts", "boom\n", "npx vitest run", VITEST],
      [["npm test --workspace=a", "npm test --workspace=b"], "npm test --workspace=b", "boom\n", "npm test --workspace=a", NODE],
      [["npx mocha test/unit"], "npx mocha test/integration/pay.js", "  1 failing\n", "npx mocha test/unit", "  4 passing (3ms)\n"],
    ];
    for (const [rows, red, redOutput, green, greenOutput] of F1)
      for (const order of rows.length > 1 ? [rows, [...rows].reverse()] : [rows])
        test(`${red} stays red after ${green} (rows ${order.join(", ")})`, () => {
          const dir = project(...order.map((command, i) => [`gate:${i}`, command]));
          fail(dir, red, redOutput);
          assert.equal(state(dir), "red");
          ok(dir, green, greenOutput);
          assert.equal(state(dir), "red");
        });

    test("a run in another folder is no run of the row", () => {
      for (const [row, command] of [["npm test", "npm --prefix pkg test"], ["make test", "make -C sub test"]]) {
        const dir = gate(row);
        ok(dir, command);
        assert.equal(state(dir), "stale", command);
      }
    });
  });

  // Review of 0480aad, lane 2 F2: another row that holds one command of the whole row.
  describe("the whole row in one command, next to a row with one of its commands", () => {
    const WHOLE = "bundle exec rubocop && bundle exec rspec";
    for (const other of [["test", "bundle exec rspec"], ["gate:full", "bundle exec rubocop && bundle exec rspec spec/unit"]])
      for (const isFirst of [true, false])
        test(`${other[0]} ${isFirst ? "first" : "last"}: a green run of the row is whole`, () => {
          const rows = [["gate:fast", WHOLE]];
          const dir = project(...(isFirst ? [other, ...rows] : [...rows, other]));
          ok(dir, WHOLE, "12 examples, 0 failures\n");
          assert.deepEqual(both(dir), ["green", "whole"]);
        });

    test("a command of the row alone, or with a longer row in its place, is not the whole row", () => {
      const alone = project(["gate:fast", "tox && tox -e e2e"]);
      ok(alone, "tox -e e2e", "ok\n");
      assert.notEqual(coverage(alone), "whole");
      const longer = project(["gate:fast", "ruff . && tox"], ["test", "tox -e e2e"]);
      ok(longer, "ruff . && tox -e e2e", "ok\n");
      assert.notEqual(coverage(longer), "whole");
    });
  });

  test("a passing run with a line that starts with a count of failing things is green", () => {
    for (const [command, output] of [
      ["npx mocha", "  retry\n    2 failing requests\n      ✔ are retried\n\n  1 passing (10ms)\n"],
      ["npm test", "1 failing health check, retried\n  3 passing (10ms)\n"],
      ["make test", "3 failing tests are in quarantine\nok\n"],
    ]) {
      const dir = gate(command);
      ok(dir, command, output);
      assert.equal(state(dir), "green", command);
    }
    for (const end of ["", "  ", "\r"]) {
      const dir = gate("npx mocha");
      fail(dir, "npx mocha --config slow.json", `  3 passing\n  1 failing${end}\n`);
      ok(dir, "npx mocha", "  3 passing\n");
      assert.equal(state(dir), "red", JSON.stringify(end));
    }
  });

  describe("a suffixed script name", () => {
    for (const command of ["npm run test:types", "make check-x"])
      for (const rows of [[], [["test", "pytest"]]])
        test(`${command} with no summary is stale (${rows.length} rows)`, () => {
          const dir = project(...rows);
          ok(dir, command, "ok\n");
          assert.equal(state(dir), "stale");
        });

    test("a suffixed name with counts, and a plain name, stay green", () => {
      const dir = project(["test", "pytest"]);
      ok(dir, "npm run test:types", NODE);
      assert.deepEqual(both(dir), ["green", "partial"]);
      const plain = project(["test", "pytest"]);
      ok(plain, "npm test", "ok\n");
      assert.deepEqual(both(plain), ["green", "whole"]);
    });
  });

  test("T23: one whole run makes the coverage whole", () => {
    const dir = gate("pytest");
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "partial");
    ok(dir, "pytest");
    assert.equal(coverage(dir), "whole");
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "whole");
  });

  test("T24: coverage reads only runs of this code", () => {
    const dir = gate("pytest");
    ok(dir, "pytest");
    write(dir, { "a.py": SAFE + "# edit\n" });
    ok(dir, "pytest -k one");
    assert.equal(coverage(dir), "partial");
  });

  test("T25: coverage exists only for green", () => {
    const tests = (dir) => main(["grade"], dir).grade.tests;
    const none = project();
    assert.deepEqual(both(none), ["none", null]);
    const dir = gate("pytest");
    assert.deepEqual(both(dir), ["stale", null]);
    fail(dir, "pytest");
    assert.deepEqual(both(dir), ["red", null]);
    assert.equal("coverage" in tests(dir), false);
    write(dir, { "a.py": SAFE + "# edit\n" });
    assert.deepEqual(both(dir), ["stale", null]);
    assert.equal("coverage" in tests(dir), false);
  });

  test("T26: a staged run carries its coverage", () => {
    const dir = gate("pytest");
    write(dir, { "a.py": SAFE + "# staged\n" });
    git(dir, "add", "-A");
    write(dir, { "a.py": SAFE + "# working folder\n" });
    const here = loadProject(dir);
    const verify = (command) => recordStagedRun(here, { code: stagedFingerprint(here), command, output: PY, exit: 0, dir });
    const entry = () => Object.values(JSON.parse(readFileSync(join(dir, ".git/shark-health/staged-tests.json"), "utf8")))[0];
    verify("pytest tests/test_a.py");
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "partial" });
    verify("pytest");
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "whole" });
    assert.equal(entry().coverage, "whole");
    verify("npm run lint && make test");
    assert.deepEqual([stagedTestState(here), entry().coverage], [{ state: "green", isPart: true, coverage: "whole" }, "whole"]);
  });

  test("T26: a staged entry of an older kit reads as partial", () => {
    const dir = gate("pytest");
    const here = loadProject(dir);
    recordStagedRun(here, { code: stagedFingerprint(here), command: "pytest", output: PY, exit: 0, dir });
    const file = join(dir, ".git/shark-health/staged-tests.json");
    const entries = JSON.parse(readFileSync(file, "utf8"));
    for (const entry of Object.values(entries)) delete entry.coverage;
    writeFileSync(file, JSON.stringify(entries));
    assert.deepEqual(stagedTestState(here), { state: "green", isPart: false, coverage: "partial" });
  });

  test("T26: the next staged run after an entry of an older kit starts with no runs", () => {
    const dir = gate("pytest");
    write(dir, { "a.py": SAFE + "# staged\n" });
    git(dir, "add", "-A");
    write(dir, { "a.py": SAFE + "# working folder\n" });
    const here = loadProject(dir);
    const file = join(dir, ".git/shark-health/staged-tests.json");
    const code = stagedFingerprint(here);
    recordStagedRun(here, { code, command: "pytest", output: PY, exit: 0, dir });
    writeFileSync(file, JSON.stringify({ [code]: { state: "red", command: "pytest", at: 1 } }));
    assert.deepEqual(stagedTestState(here), { state: "red", isPart: true, coverage: null });
    assert.equal(recordStagedRun(here, { code, command: "pytest tests/a.py", output: PY, exit: 0, dir }), "green");
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))[code].runs).length, 1);
  });

  describe("the staged record folds its runs as the working record does", () => {
    const NODE_RED = "ℹ pass 1\nℹ fail 1\n";
    const staged = () => {
      const dir = gate("node --test");
      write(dir, { "a.py": SAFE + "# staged\n" });
      git(dir, "add", "-A");
      write(dir, { "a.py": SAFE + "# working folder\n" });
      const here = loadProject(dir);
      const verify = (command, output, exit, folder = dir) => recordStagedRun(here, { code: stagedFingerprint(here), command, output, exit, dir: folder });
      return { here, verify, dir };
    };

    test("a narrower green staged run does not hide a red one", () => {
      const { here, verify } = staged();
      assert.equal(verify("node --test", NODE_RED, 1), "red");
      assert.equal(verify("node --test b.test.mjs", NODE, 0), "red");
      assert.deepEqual(stagedTestState(here), { state: "red", isPart: true, coverage: null });
    });

    test("the same staged run clears itself in a new worktree", () => {
      const { here, verify } = staged();
      verify("node --test", NODE_RED, 1);
      verify("node --test b.test.mjs", NODE, 0);
      const other = mkdtempSync(join(tmpdir(), "health-test-"));
      dirs.push(other);
      assert.equal(verify("node --test", NODE, 0, other), "green");
      assert.deepEqual(stagedTestState(here), { state: "green", isPart: true, coverage: "whole" });
    });

    test("a failed command on the staged part is red until its tests pass alone", () => {
      const { here, verify } = staged();
      assert.equal(verify("node --test && ruff check", NODE, 1), "red");
      assert.equal(stagedTestState(here).state, "red");
      assert.equal(verify("node --test", NODE, 0), "green");
      assert.equal(stagedTestState(here).state, "green");
    });

    test("a failed command on the staged part with no result is cleared by the whole row, one with counts is not", () => {
      for (const [output, state] of [["boom\n", "green"], [NODE, "red"]]) {
        const { verify } = staged();
        assert.equal(verify("node --test --bogus && ruff check", output, 1), "red");
        assert.equal(verify("node --test", NODE, 0), state, output);
      }
    });

    test("a failed command with a red run leaves its green run green", () => {
      const { verify } = staged();
      assert.equal(verify("node --test && pytest", NODE + PY_RED, 1), "red");
      assert.equal(verify("pytest", PY, 0), "green");
    });

    test("the record keeps 20 staged parts", () => {
      const { here, dir } = staged();
      for (let i = 1; i <= 22; i++) recordStagedRun(here, { code: `part-${i}`, command: "node --test", output: NODE, exit: 0, dir });
      const kept = Object.keys(JSON.parse(readFileSync(join(dir, ".git/shark-health/staged-tests.json"), "utf8")));
      assert.deepEqual([kept.length, kept[0], kept.at(-1)], [20, "part-3", "part-22"]);
    });
  });

  describe("the grade", () => {
    const graded = (command) => {
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      ok(dir, command);
      const { grade, text } = main(["grade", "--force"], dir);
      return { grade, text, run: lastTestRun(loadProject(dir)), cached: main(["grade", "--cached"], dir).text };
    };
    test("G1a: the grade says that a green run is partial", () => {
      const { grade, run } = graded("pytest -k one");
      assert.deepEqual(grade.tests, { ...run, state: "green", coverage: "partial", verdict: "partial" });
    });
    test("G1d: the grade gives the verdict of the shown run: green, red", () => {
      assert.equal(graded("pytest").grade.tests.verdict, "green");
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      recordTestRun(dir, "pytest", "==== 2 failed, 8 passed in 1.0s ====");
      assert.equal(main(["grade", "--force"], dir).grade.tests.verdict, "red");
    });
    test("G1b: the grade text names a partial run", () => {
      const { text, cached, grade } = graded("pytest -k one");
      assert.match(text, /; tests green \(partial run\)\.$/);
      assert.match(cached, /; tests green \(partial run\)/);
      assert.deepEqual([grade.overall.grade, grade.overall.cappedBy], ["A+", undefined]);
    });
    test("G1c: a whole run changes no grade text", () => {
      const { text, grade } = graded("pytest");
      assert.equal(grade.tests.coverage, "whole");
      const dims = grade.dimensions.map((d) => `${d.name} ${d.grade ?? "-"}`).join(", ");
      const notVerified = grade.notVerified?.length ? `; not verified: ${grade.notVerified.join("; ")}` : "";
      assert.equal(text, `code-health: grade ${grade.overall.grade} (${dims})${notVerified}.`);
    });
  });

  // D-20261201-5f8a: a red run with no test result can be dismissed with a reason; a counted failure never.
  describe("tests dismiss", () => {
    const GO = "ok  \tx\t0.1s\n";
    const TYPO = "go test -timout 5m ./...";
    const USAGE_ERROR = "flag provided but not defined: -timout\n";
    const keyId = (key) => createHash("sha256").update(key).digest("hex").slice(0, 12);
    const workingRuns = (dir) => JSON.parse(readFileSync(recordFile(dir), "utf8")).runs;
    const stagedFile = (dir) => join(dir, ".git/shark-health/staged-tests.json");
    const stagedEntryOf = (dir) => Object.values(JSON.parse(readFileSync(stagedFile(dir), "utf8")))[0];
    const idOf = (runs, command) => keyId(Object.keys(runs).find((key) => key.endsWith(`|${command}`)));
    const workingId = (dir, command) => idOf(workingRuns(dir), command);
    const dismiss = (dir, id, reason = "typing error") => main(["tests", "dismiss", id, "--reason", reason], dir);
    const typo = (dir) => (fail(dir, TYPO, USAGE_ERROR), workingId(dir, TYPO));
    const stagedPart = () => {
      const dir = gate("go test ./...");
      write(dir, { "a.py": SAFE + "# staged\n" });
      git(dir, "add", "-A");
      write(dir, { "a.py": SAFE + "# working folder\n" });
      const here = loadProject(dir);
      const verify = (command, output, exit) => recordStagedRun(here, { code: stagedFingerprint(here), command, output, exit, dir });
      return { dir, here, verify };
    };

    test("dismiss: a red run with no test result stops being red, with its reason", () => {
      const dir = gate("go test ./...");
      ok(dir, "go test ./...", GO);
      const id = typo(dir);
      assert.equal(state(dir), "red");
      const r = dismiss(dir, id, "  typing error ");
      assert.deepEqual([r.code, r.dismissed.id, r.dismissed.command, r.dismissed.record, r.dismissed.reason], [0, id, TYPO, "working", "typing error"]);
      assert.equal(r.dismissed.dir, workingRuns(dir)[Object.keys(workingRuns(dir)).at(-1)].dir);
      assert.deepEqual(both(dir), ["green", "whole"]);
      const { dismissed } = Object.values(workingRuns(dir)).at(-1);
      assert.deepEqual([dismissed.reason, dismissed.at], ["typing error", r.dismissed.at]);
      const out = spawnSync("node", [SCRIPT, "tests", "dismiss", id, "--reason", "again", "--json"], { cwd: dir, encoding: "utf8" });
      assert.deepEqual([out.status, JSON.parse(out.stdout).dismissed.reason], [0, "again"]);
    });

    test("a dismissed run alone leaves the code stale", () => {
      const dir = gate("go test ./...");
      assert.equal(dismiss(dir, typo(dir)).code, 0);
      assert.deepEqual(both(dir), ["stale", null]);
      assert.equal(lastTestRun(loadProject(dir)).failing, false);
    });

    test("a doubt is red with its command, the grade shows it, and a dismissal ends it with its reason", () => {
      const dir = gate("go test ./...");
      ok(dir, "go test ./...", GO);
      fail(dir, 'cd "$W" && go test ./...', "FAIL\tx\t0.1s\n");
      assert.deepEqual(redRuns(loadProject(dir), "working").map(({ command, canDismiss, doubt }) => [command, canDismiss, doubt]), [["go test ./...", true, true]]);
      assert.deepEqual([both(dir), lastTestRun(loadProject(dir)).failing], [["red", null], true]);
      const id = keyId("doubt|go test ./...");
      assert.equal(dismiss(dir, id, "ran in the other repository").code, 0);
      assert.deepEqual(dismissedRuns(loadProject(dir)).map(({ command, reason }) => [command, reason]), [["go test ./...", "ran in the other repository"]]);
      assert.equal(state(dir), "green");
    });

    test("a doubt is not written for a failure in a known folder, and a whole run in the known folder ends it", () => {
      const dir = gate("go test ./...");
      fail(dir, 'cd "$W" && go test ./...', "FAIL\tx\t0.1s\n");
      ok(dir, "go test ./...", GO);
      assert.deepEqual([Object.values(workingRuns(dir)).some((run) => run.doubt), state(dir)], [false, "green"]);
    });

    // Review of 4cc9ad9, F1: the summary of another runner in the output hid the failure mark.
    test("dismiss refuses a run whose output shows a failure of any runner", () => {
      const GO_RED = "--- FAIL: TestTotal (0.00s)\n";
      for (const output of [`F.\n${GO_RED}FAILED tests/test_a.py::test_total\n1 failed, 1 passed in 0.02s\n`, `${GO_RED}boom\n`, "ℹ pass 1\nℹ fail 1\n"]) {
        const dir = gate("pytest");
        recordTestRun(dir, "pytest -q tests/test_b.py", PY, { exit: "ok" });
        recordTestRun(dir, "pytest -q", output, { exit: "failed" });
        const red = Object.entries(workingRuns(dir)).find(([, run]) => run.failing === true || run.failed > 0);
        assert.equal(dismiss(dir, keyId(red[0])).code, 1, output);
        assert.equal(state(dir), "red", output);
      }
    });

    test("dismiss refuses a run with a test result", () => {
      for (const [command, output, exit] of [
        ["pytest", PY_RED, "failed"],
        ["npx mocha", "  2 failing\n", "failed"],
        ["npx mocha | tail", "  2 failing\n", "ok"],
        ["pytest", PY, "failed"],
        ["pytest", PY, "ok"],
        ["pytest", "", null],
      ]) {
        const dir = gate("pytest");
        recordTestRun(dir, command, output, { exit });
        const before = readFileSync(recordFile(dir), "utf8");
        const r = dismiss(dir, keyId(Object.keys(workingRuns(dir))[0]));
        assert.deepEqual([r.code, /this run has a test result/.test(r.text)], [1, true], `${command} ${output}`);
        assert.equal(readFileSync(recordFile(dir), "utf8"), before);
      }
    });

    test("dismiss refuses a counted failure whose output was hidden the next time", () => {
      for (const hidden of ["node --test > out.txt 2>&1", "node --test"]) {
        const dir = gate("node --test");
        fail(dir, "node --test", "ℹ pass 1\nℹ fail 1\n");
        for (let i = 0; i < 2; i++) fail(dir, hidden, "boom\n");
        assert.equal(dismiss(dir, workingId(dir, "node --test")).code, 1, hidden);
        assert.equal(state(dir), "red");
      }
      const { verify, dir, here } = stagedPart();
      verify("node --test", "ℹ pass 1\nℹ fail 1\n", 1);
      verify("node --test > out.txt", "boom\n", 1);
      assert.equal(dismiss(dir, idOf(stagedEntryOf(dir).runs, "node --test")).code, 1);
      assert.equal(stagedTestState(here).state, "red");
    });

    test("a dismissal in a record does not hide a counted failure", () => {
      const dir = gate("pytest");
      fail(dir, "pytest");
      const doc = JSON.parse(readFileSync(recordFile(dir), "utf8"));
      for (const run of Object.values(doc.runs)) Object.assign(run, { dismissed: { reason: "x", at: "y" } });
      writeFileSync(recordFile(dir), JSON.stringify(doc));
      assert.equal(state(dir), "red");
      assert.equal(main(["grade"], dir).grade.tests.dismissed, undefined);
    });

    test("dismiss: usage and a run that is not there", () => {
      const dir = gate("go test ./...");
      const id = typo(dir);
      const code = (...args) => main(["tests", "dismiss", ...args], dir).code;
      assert.equal(code(), 2);
      assert.equal(code("--reason", "x"), 2);
      for (const bad of ["abc", `${id}0`, id.toUpperCase().replace(/^./, "G")]) assert.equal(code(bad, "--reason", "x"), 2, bad);
      assert.equal(code(id), 2);
      for (const bad of ["", "  ", "two\nlines", "a b", "bell\u0007", "\u001b[31mred", "x".repeat(201)]) assert.equal(code(id, "--reason", bad), 2, JSON.stringify(bad));
      assert.equal(code("0123456789ab", "--reason", "x"), 3);
      assert.equal(state(dir), "red");
      assert.equal(code(id, "--reason", "x".repeat(200)), 0);
      assert.equal(main(["tests", "dismiss", id, "--reason", "x"], gate("pytest")).code, 3, "no record");
    });

    test("a dismissal ends at the next source edit", () => {
      const dir = gate("go test ./...");
      const id = typo(dir);
      dismiss(dir, id);
      write(dir, { "a.py": SAFE + "# edit\n" });
      assert.equal(dismiss(dir, id).code, 3);
      assert.equal(main(["grade"], dir).grade.tests.dismissed, undefined);
      fail(dir, TYPO, USAGE_ERROR);
      assert.equal(state(dir), "red");
    });

    test("a dismissed run that fails again is red again", () => {
      for (const [output, canDismiss] of [[USAGE_ERROR, 0], ["--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n", 1]]) {
        const dir = gate("go test ./...");
        ok(dir, "go test ./...", GO);
        const id = typo(dir);
        dismiss(dir, id);
        assert.equal(state(dir), "green");
        fail(dir, TYPO, output);
        assert.equal(state(dir), "red", output);
        assert.equal(dismiss(dir, id).code, canDismiss, output);
      }
    });

    test("a red run of another step stays red after a dismissal", () => {
      const dir = gate("go test ./...");
      fail(dir, "go test ./a", "--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n");
      dismiss(dir, typo(dir));
      assert.equal(state(dir), "red");
      assert.equal(main(["grade", "--force"], dir).grade.tests.failing ?? main(["grade"], dir).grade.tests.failed > 0, true);
    });

    test("dismiss works on the run of a staged part", () => {
      const alone = stagedPart();
      assert.equal(alone.verify(TYPO, USAGE_ERROR, 2), "red");
      const r = dismiss(alone.dir, idOf(stagedEntryOf(alone.dir).runs, TYPO));
      assert.deepEqual([r.code, r.dismissed.record, stagedEntryOf(alone.dir).state], [0, "staged", "partial"]);
      assert.equal(stagedTestState(alone.here).state, "stale");

      const passed = stagedPart();
      passed.verify("go test ./...", GO, 0);
      passed.verify(TYPO, USAGE_ERROR, 2);
      dismiss(passed.dir, idOf(stagedEntryOf(passed.dir).runs, TYPO));
      assert.deepEqual([stagedEntryOf(passed.dir).state, stagedEntryOf(passed.dir).coverage], ["green", "whole"]);
      assert.equal(stagedTestState(passed.here).state, "green");
      assert.equal(passed.verify(TYPO, USAGE_ERROR, 2), "red", "the same step again");

      const counted = stagedPart();
      counted.verify("go test ./a", "--- FAIL: TestA (0.0s)\nFAIL\tx\t0.1s\n", 1);
      counted.verify(TYPO, USAGE_ERROR, 2);
      dismiss(counted.dir, idOf(stagedEntryOf(counted.dir).runs, TYPO));
      assert.equal(stagedEntryOf(counted.dir).state, "red");
      assert.equal(dismiss(counted.dir, idOf(stagedEntryOf(counted.dir).runs, "go test ./a")).code, 1);
    });

    test("one run with one id in both records: each dismiss takes one of them", () => {
      const { dir, here } = stagedPart();
      const id = typo(dir);
      const worktree = mkdtempSync(join(tmpdir(), "health-test-"));
      dirs.push(worktree);
      recordStagedRun(here, { code: stagedFingerprint(here), command: `cd ${dir} && ${TYPO}`, output: USAGE_ERROR, exit: 2, dir: worktree });
      assert.equal(idOf(stagedEntryOf(dir).runs, TYPO), id);
      assert.deepEqual([dismiss(dir, id).dismissed.record, stagedEntryOf(dir).state], ["working", "red"]);
      assert.deepEqual([dismiss(dir, id).dismissed.record, stagedEntryOf(dir).state], ["staged", "partial"]);
    });

    test("the grade shows a dismissed run and is not capped by it", () => {
      const dir = repo({ "a.py": SAFE, ...ARCH_OK });
      const id = typo(dir);
      assert.equal(main(["grade", "--force"], dir).grade.overall.grade, "C");
      const { at } = dismiss(dir, id).dismissed;
      const { grade, text } = main(["grade"], dir);
      assert.deepEqual(grade.tests.dismissed, [{ id, command: TYPO, reason: "typing error", at }]);
      assert.deepEqual([grade.overall.grade, grade.overall.cappedBy], ["A+", undefined]);
      assert.match(text, /; 1 failed run with no test result dismissed: `go test -timout 5m \.\/\.\.\.` \(typing error\)\.$/);
      assert.match(main(["grade", "--cached"], dir).text, /1 failed run with no test result dismissed/);
      fail(dir, "pytest");
      const capped = main(["grade"], dir).grade;
      assert.deepEqual([capped.overall.grade, capped.overall.cappedBy, capped.tests.dismissed.length], ["C", ["2 failing tests"], 1]);
    });

    test("the grade shows a dismissed run of the staged part, also when nothing ran in the working folder", () => {
      const { dir, verify } = stagedPart();
      verify(TYPO, USAGE_ERROR, 2);
      dismiss(dir, idOf(stagedEntryOf(dir).runs, TYPO));
      const { tests } = main(["grade"], dir).grade;
      assert.deepEqual([tests.dismissed.map((run) => run.command), tests.failing, tests.state], [[TYPO], false, "stale"]);
    });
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

describe("tips --json", () => {
  const TIPS = [
    "shark: never git stash. A stash in a shared tree takes the work of another agent.",
    "shark: never --no-verify. The hooks are the gate.",
    "shark: one reason for each commit. A refactor never shares a commit with a behaviour change.",
    "shark: run the scoped gate for each change; the full gate one time, last.",
    "shark: a known defect gets a failing regression test first, then the fix.",
    "shark: measure a baseline before you add complexity.",
    "shark: a report names the gate that ran and each file not committed.",
    "shark: ask the design question before the build, with one recommendation.",
  ];

  test("the 8 tips, byte for byte and in order", () => {
    const dir = repo({ "src/q.py": SAFE });
    const out = JSON.parse(spawnSync("node", [SCRIPT, "tips", "--json"], { cwd: dir, encoding: "utf8" }).stdout);
    assert.deepEqual([out.code, out.tips], [0, TIPS]);
  });

  test("it works outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "health-nogit-"));
    dirs.push(dir);
    assert.equal(JSON.parse(spawnSync("node", [SCRIPT, "tips", "--json"], { cwd: dir, encoding: "utf8" }).stdout).tips.length, 8);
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
