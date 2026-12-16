// The test inputs, for shark:code-health: which files of a repository count for the test state (D-20261216-1bbc).
// Every file that git tracks, and each new file that git does not ignore, counts, except *.md, the files in .shark/
// and the owner ignore list. The list is one committed, append-only JSONL file (`.shark/test-ignore.jsonl`); this
// module is its only writer. Events: add { glob, reason, decision }, remove { glob, reason }. Each has v, at and op.
// An add needs a decision that the owner answered and that names the glob (D-20261216-9467).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fold as foldDecisions, STORE as DECISIONS } from "./decision-store.mjs";
import { isSource } from "./languages.mjs";

export const TEST_IGNORE = ".shark/test-ignore.jsonl";
const FORMAT = 1;
const REASON_CHARS = 200;
const TEST_FOLDER = /(^|\/)(tests?|__tests__|specs?|fixtures?|testdata)\//;
const APPROVED = new Set(["answered", "decided"]);

/** A regular expression for a glob: `**` is any path, `*` and `?` stay in one folder. */
export function globRegExp(glob) {
  const body = glob
    .replace(/[.+^$(){}|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\u0000")
    .replace(/\*\*/g, "\u0001")
    .replace(/\*/g, "[^/]{0,}")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, "(?:.+/)?")
    .replace(/\u0001/g, ".{0,}");
  return new RegExp(`^${body}$`);
}

/** The globs of the list after each event in order: [{ glob, reason, decision, at }]. A broken line is skipped. */
export function foldIgnore(text) {
  const byGlob = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.op === "add") byGlob.set(e.glob, { glob: e.glob, reason: e.reason, decision: e.decision, at: e.at });
      else if (e.op === "remove") byGlob.delete(e.glob);
    } catch {
      // a broken line of a hand edit or a merge counts as no event
    }
  }
  return [...byGlob.values()];
}

/** The entries of the ignore list of a repository. */
export const readIgnore = (root) => {
  const file = join(root, TEST_IGNORE);
  return existsSync(file) ? foldIgnore(readFileSync(file, "utf8")) : [];
};

/** Whether a path never counts: a Markdown file, or a file in .shark/. */
const isBuiltIn = (path) => path.endsWith(".md") || path.startsWith(".shark/");

/**
 * The test of whether a file counts for the test state in a repository.
 *
 * @param root - The repository root.
 * @returns A function of a path, relative to the root, that is true when the file counts.
 * @example
 * testInputOf(root)("netpol.yaml"); // true
 * testInputOf(root)("README.md"); // false
 */
export function testInputOf(root) {
  const ignored = readIgnore(root).map(({ glob }) => globRegExp(glob));
  return (path) => !isBuiltIn(path) && !ignored.some((re) => re.test(path));
}

const tracked = (root) => execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

/** What is wrong with the owner decision of an add, or null. */
function decisionProblem(root, id, glob) {
  const file = join(root, DECISIONS);
  const found = existsSync(file) ? foldDecisions(readFileSync(file, "utf8")).decisions.find((d) => d.id === id) : undefined;
  if (!found) return `no decision ${id} in ${DECISIONS}. Ask the owner first: decisions.mjs ask --question "Ignore ${glob} for the tests?"`;
  if (!APPROVED.has(found.status) || found.by !== "owner") return `decision ${id} is not answered by the owner`;
  if (![found.question, found.answer].some((text) => String(text ?? "").includes(glob))) return `decision ${id} does not name ${glob}`;
  return null;
}

/** What is wrong with the files that a glob matches, or null. */
function matchProblem(root, glob) {
  const re = globRegExp(glob);
  const hits = tracked(root).filter((path) => re.test(path));
  if (!hits.length) return `${glob} matches no tracked file`;
  const source = hits.find(isSource);
  if (source) return `${glob} matches a source file: ${source}`;
  const test = hits.find((path) => TEST_FOLDER.test(path));
  return test ? `${glob} matches a file in a test folder: ${test}` : null;
}

const reasonProblem = (reason) =>
  !reason ? "--reason is required: say why no test reads these files" : reason.length > REASON_CHARS || /[\p{Cc}\p{Cf}]/u.test(reason) ? `--reason is one line of at most ${REASON_CHARS} characters` : null;

function append(root, event) {
  const file = join(root, TEST_IGNORE);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ v: FORMAT, at: new Date().toISOString(), ...event })}\n`);
}

const refused = (text) => ({ code: 2, text: `code-health: not changed: ${text}.` });

function add(root, glob, { reason, decision }) {
  if (typeof decision !== "string") return refused(`--decision <id> is required: the id of the owner decision that names ${glob}`);
  const problem = reasonProblem(reason) ?? decisionProblem(root, decision, glob) ?? matchProblem(root, glob);
  if (problem) return refused(problem);
  append(root, { op: "add", glob, reason, decision });
  return { code: 0, text: `code-health: the tests ignore ${glob} (${decision}): ${reason}` };
}

function remove(root, glob, { reason }) {
  if (!readIgnore(root).some((e) => e.glob === glob)) return refused(`${glob} is not in the list`);
  const problem = reasonProblem(reason);
  if (problem) return refused(problem);
  append(root, { op: "remove", glob, reason });
  return { code: 0, text: `code-health: ${glob} counts for the tests again: ${reason}` };
}

function list(root) {
  const entries = readIgnore(root);
  const lines = entries.map((e) => `${e.glob}  ${e.reason} (${e.decision})`);
  return { code: 0, entries, text: lines.length ? lines.join("\n") : "code-health: the tests ignore no file (only *.md and .shark/)." };
}

const VERBS = { add, remove, list };

/**
 * `tests ignore add|remove|list`: changes or shows the owner ignore list.
 *
 * @param root - The repository root.
 * @param verb - "add", "remove" or "list".
 * @param glob - The glob of the entry, relative to the root.
 * @param options - `reason` (one line) and, for add, `decision` (the id of an owner decision that names the glob).
 * @returns `code` 0 on a change or a list, 2 on a refusal, and the `text` to print.
 * @example
 * cmdTestsIgnore(root, "add", "renovate.json", { reason: "bot config", decision: "D-20261216-9467" });
 */
export function cmdTestsIgnore(root, verb, glob, options = {}) {
  const fn = Object.hasOwn(VERBS, verb) ? VERBS[verb] : null;
  if (!fn) return { code: 2, text: "usage: health.mjs tests ignore add <glob> --reason <text> --decision <id> | remove <glob> --reason <text> | list" };
  if (verb !== "list" && !glob) return { code: 2, text: `usage: health.mjs tests ignore ${verb} <glob> --reason <text>` };
  return fn(root, glob, options);
}
