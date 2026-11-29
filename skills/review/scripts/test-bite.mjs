#!/usr/bin/env node
/**
 * Checks that the new tests of a change can fail: each new test must fail when the production code of the change is
 * taken away. A new test that still passes is hollow: it does not test this change.
 *
 * Usage:
 *   test-bite.mjs --base <ref> --cmd '<test command with {files} and {junit}>' [--head <ref>] [--root <repository>]
 *                 [--tests <regex>] [--support <regex>] [--link <path,path>] [--setup '<command>'] [--keep]
 *
 * It makes two temporary git worktrees at the head (the review never changes your tree), and runs the changed test
 * files of `<base>...<head>` three times:
 *   head       the head as it is;
 *   without    the head with each changed production file put back to its base version (an added file removed).
 *              A changed test-support file (`--support`, default DEFAULT_SUPPORT) stays at the head, and the
 *              command prints the list of the files that it put back;
 *   base       the base, with the test files that the base has. A test case that the base run has is old.
 * A new test case (in head, not in base) bites when it passes in "head" and fails in "without". The command must
 * write a JUnit XML report to `{junit}`, for example:
 *   --cmd '.venv/bin/python -m pytest {files} --junitxml={junit}'
 *   --cmd 'pnpm vitest run {files} --reporter=junit --outputFile={junit}'
 *   --cmd 'JEST_JUNIT_OUTPUT_FILE={junit} JEST_JUNIT_CLASSNAME={filepath} npx jest --ci {files} --reporters=jest-junit'
 *   (jest: give the files before --reporters, and the file path as the class name, so two files never share a key)
 * The worktrees have no ignored files: `--link .venv,node_modules` links them from the repository, and `--setup`
 * runs a command in each worktree first (for example `uv sync --frozen`).
 * A test that is changed but keeps its name counts as old: the check covers new test cases only.
 *
 * Exit codes: 0 each new test bites (a skipped case is named, and it is not a bite); 1 one or more new tests are
 * hollow, or fail at the head; 2 a usage error or a failed run; 3 the change has no new test case (the review decides
 * if it needs one); 4 the change has new test cases, and all are skipped: no new test can run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TESTS } from "../../commit-blocks/scripts/split-check.mjs";

export const EXIT = { BITES: 0, HOLLOW: 1, USAGE: 2, NO_NEW: 3, NO_RUNNABLE: 4 };
/** Files that help the tests (fixtures, helpers). They stay at the head in the run without the change. */
export const DEFAULT_SUPPORT = String.raw`conftest\.py$|(^|/)(fixtures?|testdata|testing|__fixtures__)/|test[-_]utils?`;

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

/**
 * Lists the changed files of a range, split into test files and production files.
 *
 * @param {string} root The repository.
 * @param {string} base The base ref.
 * @param {string} head The head ref.
 * @param {RegExp} testsPattern The pattern of a test file path.
 * @param {RegExp} supportPattern The pattern of a test-support file path (a fixture or a helper).
 * @returns {{ tests: string[], support: string[], prod: { path: string, status: string }[] }} Test files that exist at
 *   the head, test-support files, and production files with their status (A, M, D).
 */
export function splitChanges(root, base, head, testsPattern = new RegExp(DEFAULT_TESTS), supportPattern = new RegExp(DEFAULT_SUPPORT)) {
  const out = git(["diff", "--name-status", "--no-renames", `${base}...${head}`], root);
  const tests = [];
  const support = [];
  const prod = [];
  for (const line of out.split("\n").filter(Boolean)) {
    const [status, path] = line.split("\t");
    if (testsPattern.test(path)) {
      if (status !== "D") tests.push(path);
    } else if (supportPattern.test(path)) {
      support.push(path);
    } else {
      prod.push({ path, status: status[0] });
    }
  }
  return { tests, support, prod };
}

/**
 * Reads the test cases of a JUnit XML report, keyed by class name and name.
 *
 * @param {string} xml The report.
 * @returns {Map<string, "passed" | "failed" | "skipped">} Each case with its outcome. A case that runs more than one
 *   time (a parametrized case) is failed when one run failed.
 */
export function junitOutcomes(xml) {
  const unescape = (v) =>
    v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const out = new Map();
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (n) => unescape(new RegExp(`\\b${n}="([^"]*)"`).exec(m[1])?.[1] ?? "");
    const key = `${attr("classname")}::${attr("name")}`;
    const inner = m[3] ?? "";
    const outcome = /<(failure|error)\b/.test(inner) ? "failed" : /<skipped\b/.test(inner) ? "skipped" : "passed";
    const prev = out.get(key);
    out.set(key, prev === "failed" || outcome === "failed" ? "failed" : prev === "passed" ? "passed" : outcome);
  }
  return out;
}

/**
 * Compares the three runs.
 *
 * @param {{ head: Map<string,string>, without: Map<string,string>, base: Map<string,string> }} runs The outcomes.
 * @returns {{ key: string, verdict: "bites" | "hollow" | "fails at head" | "skipped" }[]} One row for each new case.
 */
export function compare({ head, without, base }) {
  const rows = [];
  for (const [key, outcome] of head) {
    if (base.has(key)) continue;
    let verdict;
    if (outcome === "skipped") verdict = "skipped";
    else if (outcome === "failed") verdict = "fails at head";
    else verdict = (without.get(key) ?? "failed") === "passed" ? "hollow" : "bites";
    rows.push({ key, verdict });
  }
  return rows;
}

function quote(v) {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

function runCmd(cmd, files, cwd) {
  if (files.length === 0) return new Map();
  const dir = mkdtempSync(join(tmpdir(), "test-bite-junit-"));
  const junit = join(dir, "junit.xml");
  const command = cmd.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
  const r = spawnSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try {
    if (!existsSync(junit)) {
      const tail = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n");
      throw new Error(`the command wrote no JUnit report (exit ${r.status}) in ${cwd}.\n${tail}`);
    }
    return junitOutcomes(readFileSync(junit, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function prepare(root, ref, { link = [], setup } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "test-bite-tree-"));
  rmSync(dir, { recursive: true, force: true });
  git(["worktree", "add", "--detach", "--quiet", dir, ref], root);
  for (const p of link) if (existsSync(join(root, p)) && !existsSync(join(dir, p))) symlinkSync(join(root, p), join(dir, p));
  if (setup) {
    const r = spawnSync("/bin/sh", ["-c", setup], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`the setup command failed in ${dir}: ${(r.stderr || "").trim().slice(-500)}`);
  }
  return dir;
}

/**
 * Runs the check.
 *
 * @param {{ root: string, base: string, head?: string, cmd: string, tests?: RegExp, support?: RegExp, link?: string[], setup?: string,
 *   keep?: boolean }} options The options of the command line.
 * @returns {{ rows: { key: string, verdict: string }[], tests: string[], support: string[], prod: { path: string, status: string }[] }}
 *   `prod` lists the files that the run without the change puts back to the base.
 */
export function testBite({ root, base, head = "HEAD", cmd, tests: testsPattern, support: supportPattern, link = [], setup, keep = false }) {
  const mergeBase = git(["merge-base", base, head], root).trim();
  const { tests, support, prod } = splitChanges(root, mergeBase, head, testsPattern, supportPattern);
  if (tests.length === 0) return { rows: [], tests, support, prod };
  const trees = [];
  try {
    const headTree = prepare(root, head, { link, setup });
    trees.push(headTree);
    const withoutTree = prepare(root, head, { link, setup });
    trees.push(withoutTree);
    for (const { path, status } of prod) {
      if (status === "A") rmSync(join(withoutTree, path), { force: true });
      else git(["checkout", mergeBase, "--", path], withoutTree);
    }
    const head_ = runCmd(cmd, tests, headTree);
    const without = runCmd(cmd, tests, withoutTree);
    git(["checkout", "--detach", "--quiet", mergeBase], headTree);
    const baseTests = tests.filter((t) => existsSync(join(headTree, t)));
    const baseRun = runCmd(cmd, baseTests, headTree);
    return { rows: compare({ head: head_, without, base: baseRun }), tests, support, prod };
  } finally {
    if (!keep) for (const t of trees) spawnSync("git", ["worktree", "remove", "--force", t], { cwd: root });
  }
}

/**
 * Turns the rows of a run into the exit code and the result line.
 *
 * @param {{ key: string, verdict: string }[]} rows One row for each new case, at least one.
 * @returns {{ code: number, line: string }} The exit code and the "Test bite: ..." line for the review.
 */
export function summarize(rows) {
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const hollow = count("hollow");
  const failing = count("fails at head");
  const skipped = count("skipped");
  const bites = count("bites");
  if (hollow + failing > 0) {
    return { code: EXIT.HOLLOW, line: `Test bite: ${hollow ? "hollow" : "fails at head"}. ${hollow} hollow, ${failing} failing at the head.` };
  }
  if (bites === 0) {
    return { code: EXIT.NO_RUNNABLE, line: `Test bite: no runnable new tests. Each new test case is skipped (${skipped}): none was run.` };
  }
  const note = skipped ? ` ${skipped} skipped, not verified.` : "";
  return { code: EXIT.BITES, line: `Test bite: bites: ${bites} of ${rows.length}.${note}` };
}

const USAGE =
  "usage: test-bite.mjs --base <ref> --cmd '<command with {files} and {junit}>' [--head <ref>] [--root <dir>] [--tests <regex>] [--support <regex>] [--link a,b] [--setup '<cmd>'] [--keep]";

/** The options of the command line, or null when --base or a --cmd with {files} and {junit} is missing. */
function parseOptions(argv) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const regex = (name) => (opt(name) ? new RegExp(opt(name)) : undefined);
  const base = opt("base");
  const cmd = opt("cmd");
  if (!base || !cmd || !cmd.includes("{files}") || !cmd.includes("{junit}")) return null;
  return {
    root: resolve(opt("root", process.cwd())),
    base,
    head: opt("head", "HEAD"),
    cmd,
    tests: regex("tests"),
    support: regex("support"),
    link: (opt("link", "") || "").split(",").map((s) => s.trim()).filter(Boolean),
    setup: opt("setup"),
    keep: argv.includes("--keep"),
  };
}

/** Prints the result of a run and gives the exit code. */
function report({ rows, tests, support, prod }) {
  console.log(`test-bite: ${tests.length} changed test files, ${support.length} test-support files, ${prod.length} changed production files, ${rows.length} new test cases.`);
  console.log(`test-bite: put back to the base in the run without the change: ${prod.map((f) => f.path).join(", ") || "none"}.`);
  console.log(`test-bite: kept at the head as test support: ${support.join(", ") || "none"}.`);
  if (rows.length === 0) {
    console.log("test-bite: no new test case. Test bite: no new tests.");
    return EXIT.NO_NEW;
  }
  for (const r of rows) console.log(`${r.verdict === "bites" ? "ok    " : r.verdict.toUpperCase().padEnd(6)} ${r.key}`);
  const { code, line } = summarize(rows);
  console.log(`test-bite: ${line}`);
  return code;
}

function main(argv) {
  const options = parseOptions(argv);
  if (options === null) {
    console.error(USAGE);
    return EXIT.USAGE;
  }
  try {
    return report(testBite(options));
  } catch (e) {
    console.error(`test-bite: ${e.message}`);
    return EXIT.USAGE;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
