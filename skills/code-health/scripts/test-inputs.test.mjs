import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { git, repo, SAFE, write } from "./health.fixture.mjs";
import { loadProject, main, recordTestRun, testState } from "./health.mjs";
import { TEST_IGNORE } from "./test-inputs.mjs";

// D-20261216-1bbc: every file counts for the test state, except *.md, .shark/ and the owner ignore list. Seen
// 2026-12-16 in logout-infra ca87df5: the fix was a .yaml edit, the fingerprint held only language files, so the red
// test-first run stayed on "this code" and a passed gate printed "tests: red".
const RED = "==== 1 failed, 9 passed in 1.0s ====";
const GREEN = "==== 10 passed in 1.0s ====";
const INFRA = { "a.py": SAFE, "netpol.yaml": "egress: [a, b]\n", "main.tf": "x = 1\n", "renovate.json": "{}\n", "tests/fixtures/logo.png": "png\n", "docs/x.md": "x\n" };
const state = (dir) => testState(loadProject(dir));
const ignore = (dir, ...args) => main(["tests", "ignore", ...args], dir);
let ids = 0;
/** Appends one event to the decisions store, in its format (decision-store.mjs), and returns the id. */
function decision(dir, { op = "decide", question, by }) {
  const id = `D-20261216-${String(ids++).padStart(4, "0")}`;
  mkdirSync(join(dir, ".shark"), { recursive: true });
  const answer = op === "decide" ? { answer: "yes", by } : {};
  appendFileSync(join(dir, ".shark", "decisions.jsonl"), `${JSON.stringify({ v: 1, at: new Date().toISOString(), id, op, question, scope: "tests", ...answer })}\n`);
  return id;
}
const owner = (dir, question) => decision(dir, { question, by: "owner" });

describe("the files that count for the test state (D-20261216-1bbc)", () => {
  test("a red test-first run, then a fix in a .yaml file: the state is no longer red; a green run then is green", () => {
    const dir = repo(INFRA);
    recordTestRun(dir, "pytest tests/test_netpol.py", RED);
    assert.equal(state(dir), "red");
    write(dir, { "netpol.yaml": "egress: [a]\n" });
    assert.equal(state(dir), "stale");
    recordTestRun(dir, "pytest", GREEN);
    assert.equal(state(dir), "green");
  });

  for (const [file, text] of [["main.tf", "x = 2\n"], ["netpol.yaml", "egress: []\n"], ["tests/fixtures/logo.png", "png2\n"], ["new.sh", "echo\n"]]) {
    test(`a green run, then an edit of ${file}: the state is stale`, () => {
      const dir = repo(INFRA);
      recordTestRun(dir, "pytest", GREEN);
      write(dir, { [file]: text });
      assert.equal(state(dir), "stale");
    });
  }

  test("an edit of a .md file or of a file in .shark/ keeps a green run green", () => {
    const dir = repo(INFRA);
    recordTestRun(dir, "pytest", GREEN);
    write(dir, { "docs/x.md": "y\n", "README.md": "new\n", ".shark/tasks.jsonl": "{}\n" });
    assert.equal(state(dir), "green");
  });
});

describe("tests ignore: the owner ignore list", () => {
  test("an entry with an owner decision that names it keeps a green run green after an edit of that file", () => {
    const dir = repo(INFRA);
    const id = owner(dir, "ignore renovate.json for the tests?");
    const added = ignore(dir, "add", "renovate.json", "--reason", "the bot config, no test reads it", "--decision", id);
    assert.equal(added.code, 0, added.text);
    recordTestRun(dir, "pytest", GREEN);
    write(dir, { "renovate.json": "{\"x\":1}\n" });
    assert.equal(state(dir), "green");
    assert.match(ignore(dir, "list").text, /renovate\.json.{0,}the bot config/);
  });

  test("remove needs no decision, and the file counts again", () => {
    const dir = repo(INFRA);
    const id = owner(dir, "ignore renovate.json for the tests?");
    ignore(dir, "add", "renovate.json", "--reason", "bot config", "--decision", id);
    assert.equal(ignore(dir, "remove", "renovate.json", "--reason", "a test reads it now").code, 0);
    recordTestRun(dir, "pytest", GREEN);
    write(dir, { "renovate.json": "{\"x\":2}\n" });
    assert.equal(state(dir), "stale");
  });

  test("add refuses each entry that the owner did not approve, or that can hide a test input", () => {
    const dir = repo(INFRA);
    const open = decision(dir, { op: "ask", question: "ignore renovate.json?" });
    const byAgent = decision(dir, { question: "ignore renovate.json?", by: "agent" });
    const other = owner(dir, "ignore main.tf?");
    const named = (glob) => owner(dir, `ignore ${glob}?`);
    const cases = [
      [["renovate.json", "--reason", "r"], /--decision/],
      [["renovate.json", "--decision", named("renovate.json")], /--reason/],
      [["renovate.json", "--reason", "r", "--decision", "D-20990101-0000"], /no decision D-20990101-0000/],
      [["renovate.json", "--reason", "r", "--decision", open], /not answered by the owner/],
      [["renovate.json", "--reason", "r", "--decision", byAgent], /not answered by the owner/],
      [["renovate.json", "--reason", "r", "--decision", other], /does not name renovate\.json/],
      [["*.py", "--reason", "r", "--decision", named("*.py")], /source file: a\.py/],
      [["tests/**", "--reason", "r", "--decision", named("tests/**")], /test folder: tests\/fixtures\/logo\.png/],
      [["nothing.cfg", "--reason", "r", "--decision", named("nothing.cfg")], /matches no tracked file/],
    ];
    for (const [args, why] of cases) {
      const out = ignore(dir, "add", ...args);
      assert.notEqual(out.code, 0, args.join(" "));
      assert.match(out.text, why, args.join(" "));
    }
    assert.equal(existsSync(join(dir, TEST_IGNORE)), false);
  });

  test("the list is a committed store with one event for each change", () => {
    const dir = repo(INFRA);
    const id = owner(dir, "ignore renovate.json for the tests?");
    ignore(dir, "add", "renovate.json", "--reason", "bot config", "--decision", id);
    const events = readFileSync(join(dir, TEST_IGNORE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(events.map(({ op, glob, reason, decision }) => ({ op, glob, reason, decision })), [{ op: "add", glob: "renovate.json", reason: "bot config", decision: id }]);
    assert.match(git(dir, "status", "--porcelain"), /\.shark\//);
  });
});

// D-20261216: shark:init and shark:doctor suggest ignore entries from one read-only list (T-20261216-01dd).
describe("tests ignore candidates", () => {
  const MORE = { ...INFRA, "deploy/a.yaml": "a\n", "deploy/sub/b.yaml": "b\n", "deploy/run.sh": "x\n", "ops/x.yaml": "x\n", "ops/tests/y.yaml": "y\n" };

  test("it lists the files that count and are no source file and no test-folder file, and changes nothing", () => {
    const dir = repo(MORE);
    const before = git(dir, "status", "--porcelain");
    const out = ignore(dir, "candidates");
    assert.equal(out.code, 0, out.text);
    const paths = out.candidates.map((c) => c.path);
    for (const path of ["netpol.yaml", "main.tf", "renovate.json", "deploy/a.yaml", "deploy/run.sh"]) assert.ok(paths.includes(path), path);
    for (const path of ["a.py", "tests/fixtures/logo.png", "docs/x.md", "AGENTS.md", "ops/tests/y.yaml"]) assert.ok(!paths.includes(path), path);
    assert.equal(git(dir, "status", "--porcelain"), before);
  });

  test("a file on the ignore list is no candidate", () => {
    const dir = repo(MORE);
    const id = owner(dir, "ignore renovate.json for the tests?");
    ignore(dir, "add", "renovate.json", "--reason", "bot config", "--decision", id);
    assert.ok(!ignore(dir, "candidates").candidates.some((c) => c.path === "renovate.json"));
  });

  test("the files group into globs by folder and extension, and add accepts each glob", () => {
    const dir = repo(MORE);
    const { groups, text } = ignore(dir, "candidates");
    const globs = groups.map((g) => g.glob);
    assert.ok(globs.includes("renovate.json"), globs.join(" "));
    const yaml = groups.find((g) => g.glob === "deploy/**/*.yaml");
    assert.equal(yaml?.count, 2, globs.join(" "));
    assert.match(text, /deploy\/\*\*\/\*\.yaml {1,}2 files/);
    assert.ok(globs.includes("ops/x.yaml") && !globs.includes("ops/**/*.yaml"), "a glob that add refuses splits into its files");
    for (const glob of globs) {
      const added = ignore(dir, "add", glob, "--reason", "r", "--decision", owner(dir, `ignore ${glob}?`));
      assert.equal(added.code, 0, `${glob}: ${added.text}`);
    }
  });
});

describe("tests why", () => {
  test("a stale state names each changed file that counts, and the ignore command for a file that is no source", () => {
    const dir = repo(INFRA);
    recordTestRun(dir, "pytest", GREEN);
    write(dir, { "main.tf": "x = 3\n", "a.py": SAFE + "# e\n", "README.md": "x\n" });
    const out = main(["tests", "why"], dir);
    assert.equal(out.code, 0);
    assert.match(out.text, /stale: 2 files changed since the last test run/);
    assert.match(out.text, /main\.tf/);
    assert.match(out.text, /a\.py/);
    assert.doesNotMatch(out.text, /README\.md/);
    assert.match(out.text, /tests ignore add main\.tf --reason/);
    assert.doesNotMatch(out.text, /tests ignore add a\.py/);
  });

  // T-20261216-d7e2, seen in logout-infra: one step of the row alone kept the state stale, and tests why said that no
  // test ran, or that 0 files changed.
  const TWO_STEPS = { ...INFRA, "AGENTS.local.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `gate:fast` | `ruff check .` and `pytest` | |\n" };

  test("a stale state with runs on this code that are no run of the gate row says so, and names no changed files", () => {
    const dir = repo(TWO_STEPS);
    recordTestRun(dir, "ruff check .", "All checks passed!\n", { exit: "ok" });
    const text = main(["tests", "why"], dir).text;
    assert.match(text, /not a run of the gate row/);
    assert.doesNotMatch(text, /0 files changed|no test run on this code/);
  });

  test("a stale state from a run whose output shark could not read says so", () => {
    const dir = repo(TWO_STEPS);
    recordTestRun(dir, "pytest | tail -1", "nothing\n", { exit: "ok" });
    const text = main(["tests", "why"], dir).text;
    assert.match(text, /no result that shark could read/);
    assert.doesNotMatch(text, /0 files changed/);
  });

  test("a red state names the red run", () => {
    const dir = repo(INFRA);
    recordTestRun(dir, "pytest tests/test_netpol.py", RED);
    assert.match(main(["tests", "why"], dir).text, /red: `pytest tests\/test_netpol\.py` failed on this code/);
  });

  test("a green state says so", () => {
    const dir = repo(INFRA);
    recordTestRun(dir, "pytest", GREEN);
    assert.match(main(["tests", "why"], dir).text, /green/);
  });
});
