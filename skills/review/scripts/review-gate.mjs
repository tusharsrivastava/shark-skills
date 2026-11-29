#!/usr/bin/env node
/**
 * Checks a review file against the review standard of shark:review.
 *
 * Usage:
 *   review-gate.mjs check <review.md> [--root <repository root>] [--base <ref>] [--head <ref>] [--nit-cap <n>]
 *
 * The check reads the review file only, and git when `--base` is given. It finds these problems:
 *   - a section or the Verdict row is missing, or the verdict is not one of the four verdicts;
 *   - a Blocker without `file:line`, a failure, or evidence that is proved or observed;
 *   - a Blocker of a kind that cannot block (style, naming, preference): it is a Nit or Optional;
 *   - a Blocker whose failure is a guess ("might", "possibly"): state it, or make it a Question;
 *   - a verdict that the findings or the facts do not allow (Approve with an open Blocker, Approve when the code
 *     health is worse, a new test is hollow or fails at the head, or the Regressions fact lists a failure, Rethink without a design or intent Blocker);
 *   - an approval when Code health or Test bite is not verified, except "Approve with comments (trusted)";
 *   - more Nits than the cap;
 *   - a deferred finding without a queue item (a HANDOFF.md item, an issue, a URL);
 *   - with `--base`, a changed file that the Coverage table does not list.
 *
 * Exit codes: 0 the review passes the gate; 1 the gate found problems; 2 a usage error.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sections, table } from "../../solution-spec/scripts/spec-check.mjs";

export const VERDICTS = ["approve", "approve with comments", "request changes", "rethink"];
export const LABELS = ["blocker", "question", "nit", "optional", "fyi", "keep"];
/** The kinds of finding that can block a change. Everything else is better, not perfect. */
export const BLOCKING_KINDS = ["correctness", "security", "invariant", "tests", "health", "design", "intent", "scope"];
export const COMMENT_CASES = ["minor", "optional", "trusted"];
export const DEFAULT_NIT_CAP = 5;
const GUESS = /\b(might|possibly|potentially|perhaps|probably)\b/i;
const NOT_CHECKED = /^not (verified|configured)\b/;
const UNBROKEN = /^(none|not verified|not configured)\b/;
const CLOSED = /^\s*(withdrawn|refuted|fixed)\b/i;
const DEFERRED = /^\s*deferred\b/i;
const QUEUE_REF = /HANDOFF\.md|#\d+|https?:\/\/\S+|\b[A-Z][A-Z0-9]+-\d+\b/;
const FILE_LINE = /`?[^\s`|]+:\d+(-\d+)?`?/;

function column(header, pattern) {
  return header.findIndex((h) => pattern.test(h));
}

/**
 * Reads the item table at the top of the review, before the first level-2 heading.
 *
 * @param {string} text The review Markdown.
 * @returns {Map<string, string>} Each item in lower case, with its value.
 */
export function headerItems(text) {
  const head = text.split(/^## /m)[0];
  const { rows } = table(head);
  return new Map(rows.map((r) => [(r[0] ?? "").toLowerCase(), (r[1] ?? "").trim()]));
}

/**
 * Splits a verdict cell into the verdict and the case of "Approve with comments".
 *
 * @param {string} cell The Verdict cell, for example "Approve with comments (minor)".
 * @returns {{ verdict: string | null, commentCase: string | null }} The verdict in lower case, or null.
 */
export function parseVerdict(cell) {
  const clean = (cell ?? "").replace(/[*`]/g, "").trim().toLowerCase();
  const m = /^(approve with comments|approve|request changes|rethink)\b\s*(?:\(([^)]*)\))?/.exec(clean);
  if (!m) return { verdict: null, commentCase: null };
  return { verdict: m[1], commentCase: m[2]?.trim() ?? null };
}

/**
 * Reads the Facts table: the first word of each result, in lower case, keyed by the check.
 *
 * @param {string | undefined} body The Facts section.
 * @returns {Map<string, string>} For example "code health" -> "worse".
 */
export function facts(body) {
  const { header, rows } = table(body);
  const result = column(header, /result/);
  return new Map(
    rows.map((r) => [(r[0] ?? "").toLowerCase(), (r[result >= 0 ? result : 1] ?? "").replace(/[*`]/g, "").trim().toLowerCase()]),
  );
}

/**
 * Reads the Findings table.
 *
 * @param {string | undefined} body The Findings section.
 * @returns {{ id: string, label: string, kind: string, where: string, failure: string, evidence: string, status: string, text: string }[]}
 */
export function findings(body) {
  const { header, rows } = table(body);
  const at = (pattern, fallback) => {
    const i = column(header, pattern);
    return i >= 0 ? i : fallback;
  };
  const cols = {
    label: at(/label/, 1),
    kind: at(/kind/, -1),
    where: at(/file/, -1),
    failure: at(/failure/, -1),
    evidence: at(/evidence/, -1),
    status: at(/status/, -1),
  };
  const cell = (r, i) => (i >= 0 ? (r[i] ?? "").trim() : "");
  return rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => ({
      id: r[0] ?? "",
      label: cell(r, cols.label).replace(/[*`:]/g, "").trim().toLowerCase(),
      kind: cell(r, cols.kind).replace(/[*`]/g, "").trim().toLowerCase(),
      where: cell(r, cols.where),
      failure: cell(r, cols.failure),
      evidence: cell(r, cols.evidence),
      status: cell(r, cols.status),
      text: r.join(" "),
    }));
}

/**
 * Reads the Coverage table.
 *
 * @param {string | undefined} body The Coverage section.
 * @returns {Map<string, { status: string, reason: string }>} Each file path with its status and reason.
 */
export function coverage(body) {
  const { header, rows } = table(body);
  const status = column(header, /read|status/);
  const reason = column(header, /reason|note/);
  return new Map(
    rows.map((r) => [
      (r[0] ?? "").replace(/`/g, "").trim(),
      { status: (r[status >= 0 ? status : 1] ?? "").trim().toLowerCase(), reason: (r[reason >= 0 ? reason : 2] ?? "").trim() },
    ]),
  );
}

function wordCount(text) {
  return (text ?? "").split(/\s+/).filter(Boolean).length;
}

/**
 * Lists the files that changed between two refs.
 *
 * @param {string} root The repository root.
 * @param {string} base The base ref.
 * @param {string} head The head ref.
 * @returns {string[] | null} The paths, or null when git fails.
 */
export function changedFiles(root, base, head = "HEAD") {
  const r = spawnSync("git", ["diff", "--name-only", `${base}...${head}`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return null;
  return r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
}

/** The four sections; each missing one is a problem. */
function checkSections(text, problems) {
  const s = sections(text);
  const need = (start, title) => {
    const key = [...s.keys()].find((k) => k.startsWith(start));
    if (!key) problems.push(`The section "## ${title}" is missing.`);
    return key ? s.get(key) : undefined;
  };
  return { intent: need("intent", "Intent"), facts: need("facts", "Facts"), findings: need("findings", "Findings"), coverage: need("coverage", "Coverage") };
}

/** The Verdict row: present, one of the four verdicts, and the case of "Approve with comments". */
function checkVerdictRow(text, problems) {
  const items = headerItems(text);
  const { verdict, commentCase } = parseVerdict(items.get("verdict"));
  if (!items.has("verdict")) problems.push('The item table at the top has no "Verdict" row.');
  else if (!verdict) problems.push(`Verdict "${items.get("verdict")}" is not one of: Approve, Approve with comments (<case>), Request changes, Rethink.`);
  if (verdict === "approve with comments" && !COMMENT_CASES.includes(commentCase ?? "")) {
    problems.push(`Verdict "Approve with comments" names its case: (${COMMENT_CASES.join(" | ")}).`);
  }
  return { verdict, commentCase };
}

function checkIntent(intent, problems) {
  if (intent === undefined) return;
  if (wordCount(intent.replace(/^confirmed:.*$/gim, "")) < 8) problems.push("Intent: state what the change is for, in one or two sentences.");
  if (!/^\s*[-*]?\s*\**confirmed\**:/im.test(intent)) problems.push('Intent: add the line "Confirmed: yes | corrected | not asked (<reason>)".');
}

/** The Facts rows that each review gives; returns a lookup of a fact's result by the start of its name. */
function checkFacts(body, problems) {
  const f = facts(body);
  for (const key of ["code health", "test bite", "regressions", "gate"]) {
    if (body !== undefined && ![...f.keys()].some((k) => k.startsWith(key))) {
      problems.push(`Facts: no "${key}" row. Give the result, or "not verified: <reason>", or "not configured".`);
    }
  }
  return (key) => [...f.entries()].find(([k]) => k.startsWith(key))?.[1] ?? "";
}

/** A Blocker: a kind that blocks, a stated failure that is not a guess, and proved or observed evidence. */
function checkBlocker(x, id, problems) {
  if (!BLOCKING_KINDS.includes(x.kind)) {
    problems.push(`Findings ${id}: a Blocker of kind "${x.kind || "none"}" cannot block. Kinds that block: ${BLOCKING_KINDS.join(", ")}. Make it a Nit or Optional.`);
  }
  if (wordCount(x.failure) < 6) problems.push(`Findings ${id}: a Blocker states its failure: the inputs, the state, the wrong result.`);
  if (GUESS.test(x.failure)) problems.push(`Findings ${id}: the failure is a guess ("${GUESS.exec(x.failure)[0]}"). Prove it, or make it a Question.`);
  if (!/\b(proved|observed)\b/i.test(x.evidence)) {
    problems.push(`Findings ${id}: a Blocker needs evidence labelled proved or observed. An inferred Blocker is a Question.`);
  }
}

/** One labelled row: a file:line, a queue item when deferred, and the Blocker rules. */
function checkRow(x, id, problems) {
  if (x.label !== "keep" && x.label !== "fyi" && !FILE_LINE.test(x.where)) problems.push(`Findings ${id}: no file:line.`);
  if (DEFERRED.test(x.status) && !QUEUE_REF.test(x.text)) {
    problems.push(`Findings ${id}: "deferred" needs a queue item (HANDOFF.md, an issue, a URL). "Later" with no item is not a plan.`);
  }
  if (x.label === "blocker") checkBlocker(x, id, problems);
}

/** Each finding row; returns the count of each label. */
function checkFindings(all, nitCap, problems) {
  const counts = Object.fromEntries(LABELS.map((l) => [l, 0]));
  for (const x of all) {
    const id = x.id || "a row";
    if (!LABELS.includes(x.label)) {
      problems.push(`Findings ${id}: label "${x.label}" is not one of: ${LABELS.join(", ")}.`);
      continue;
    }
    counts[x.label] += 1;
    checkRow(x, id, problems);
  }
  if (counts.nit > nitCap) problems.push(`Findings: ${counts.nit} Nits; the cap is ${nitCap}. Keep the most useful, and give the rest as one FYI row.`);
  return counts;
}

/** An approval: no open Blocker, and no fact that says the change is worse or its tests are wrong. */
function checkApproval({ verdict, commentCase }, open, factOf, problems) {
  if (open.length) problems.push(`Verdict "${verdict}" with ${open.length} open Blocker(s): ${open.map((x) => x.id).join(", ")}.`);
  if (factOf("code health").startsWith("worse")) problems.push("Verdict: the code health is worse. A change that makes the code health worse is never approved, except in an emergency that the owner names.");
  if (factOf("test bite").startsWith("fails at head")) problems.push("Verdict: a new test fails at the head (Test bite: fails at head). The change is not ready.");
  const regressions = factOf("regressions");
  if (regressions && !UNBROKEN.test(regressions)) problems.push(`Verdict: the Regressions fact is "${regressions}". Approve only with "none", "not verified" or "not configured".`);
  if (factOf("test bite").startsWith("hollow")) problems.push("Verdict: a new test passes without the change (Test bite: hollow). A test that cannot fail is not a test of this change.");
  // Owner decision D-20261129-b034: a fact that nobody checked allows at most "Approve with comments (trusted)".
  const unchecked = ["code health", "test bite"].filter((k) => NOT_CHECKED.test(factOf(k)));
  if (unchecked.length && commentCase !== "trusted") {
    problems.push(`Verdict: ${unchecked.join(" and ")} not verified. Without the check, use "Approve with comments (trusted)".`);
  }
}

/** The verdict that the findings and the facts allow. */
function checkVerdict({ verdict, commentCase }, all, factOf, problems) {
  const open = all.filter((x) => x.label === "blocker" && !CLOSED.test(x.status));
  if (verdict === "approve" || verdict === "approve with comments") checkApproval({ verdict, commentCase }, open, factOf, problems);
  if (verdict === "approve" && all.some((x) => ["question", "nit", "optional"].includes(x.label) && !CLOSED.test(x.status))) {
    problems.push('Verdict "Approve" with open Questions, Nits or Optionals: use "Approve with comments (<case>)".');
  }
  if (verdict === "request changes" && open.length === 0) problems.push('Verdict "Request changes" with no open Blocker.');
  if (verdict === "rethink" && !open.some((x) => x.kind === "design" || x.kind === "intent")) {
    problems.push('Verdict "Rethink" needs an open Blocker of kind design or intent.');
  }
}

/** Each Coverage row has a status (and a reason when not read in full); each changed file has a row. */
function checkCoverage(body, changed, problems) {
  if (body === undefined) return;
  const cov = coverage(body);
  if (cov.size === 0) problems.push("Coverage: the table has no rows.");
  for (const [path, c] of cov) {
    if (!/^(read|skimmed|not read)\b/.test(c.status)) problems.push(`Coverage ${path}: the status is read, skimmed or not read.`);
    if (/^(skimmed|not read)\b/.test(c.status) && wordCount(c.reason) < 3) problems.push(`Coverage ${path}: "${c.status}" needs a reason.`);
  }
  for (const path of changed ?? []) if (!cov.has(path)) problems.push(`Coverage: the changed file ${path} is not listed.`);
}

/**
 * Checks a review against the gate.
 *
 * @param {string} text The review Markdown.
 * @param {{ changed?: string[] | null, nitCap?: number }} options The changed files of the scope, and the Nit cap.
 * @returns {{ problems: string[], verdict: string | null, counts: Record<string, number> }}
 */
export function check(text, { changed = null, nitCap = DEFAULT_NIT_CAP } = {}) {
  const problems = [];
  const body = checkSections(text, problems);
  const { verdict, commentCase } = checkVerdictRow(text, problems);
  checkIntent(body.intent, problems);
  const factOf = checkFacts(body.facts, problems);
  const all = findings(body.findings);
  const counts = checkFindings(all, nitCap, problems);
  checkVerdict({ verdict, commentCase }, all, factOf, problems);
  checkCoverage(body.coverage, changed, problems);
  return { problems, verdict, counts };
}

function main(argv) {
  const [mode, file, ...rest] = argv;
  const opt = (name, fallback) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  if (mode !== "check" || !file) {
    console.error("usage: review-gate.mjs check <review.md> [--root <dir>] [--base <ref>] [--head <ref>] [--nit-cap <n>]");
    return 2;
  }
  if (!existsSync(file)) {
    console.error(`review-gate: ${file} does not exist.`);
    return 2;
  }
  const root = resolve(opt("root", process.cwd()));
  const base = opt("base");
  let changed = null;
  if (base) {
    changed = changedFiles(root, base, opt("head", "HEAD"));
    if (changed === null) {
      console.error(`review-gate: git diff ${base}...${opt("head", "HEAD")} failed in ${root}.`);
      return 2;
    }
  }
  const nitCap = Number(opt("nit-cap", DEFAULT_NIT_CAP));
  const { problems, verdict, counts } = check(readFileSync(file, "utf8"), { changed, nitCap });
  const tally = Object.entries(counts).filter(([, n]) => n).map(([l, n]) => `${n} ${l}`).join(", ") || "no findings";
  console.log(`review-gate: verdict ${verdict ?? "missing"}; ${tally}.`);
  if (problems.length === 0) {
    console.log("review-gate: passed.");
    return 0;
  }
  console.log(`review-gate: ${problems.length} problems. The review is not ready for the owner.`);
  for (const p of problems) console.log(`- ${p}`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
