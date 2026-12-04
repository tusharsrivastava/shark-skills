#!/usr/bin/env node
// The decisions store: the questions that wait on the owner and the decisions taken, in one committed, append-only
// JSONL file at the repository root (`.shark/decisions.jsonl`). Write it only with this script; the shark-overdrive
// side pane and `render` read it. One line is one event; the state of a decision is the fold of its events.
//
//   decisions.mjs ask --question <text> [--option <text>]... [--recommend <text>] [--scope <area>] [--default]
//                     [--supersedes <id>]                       print the new id. --default: a default you build on,
//                                                               for the owner to confirm ("taken by default").
//   decisions.mjs answer <id> --answer <text> [--by <who>]      the owner's answer (by: owner)
//   decisions.mjs decide --question <text> --answer <text> [--scope <area>] [--supersedes <id>] [--by <who>]
//                                                               a decision taken without an open question
//   decisions.mjs withdraw <id> --reason <text>                 a question that no longer matters
//   decisions.mjs list [--open] [--json]                        the decisions, oldest first; --open: waiting only
//   decisions.mjs questions --json                              the open entries as [{ id, text, isDefault, recommend? }]
//   decisions.mjs render                                     Markdown for people: open questions, decisions
//
// A newer decision supersedes an older one with --supersedes; the older one is never edited or deleted, and the
// fold shows the link both ways (AGENTS.md, Working rules 6). Two branches that both append merge cleanly: the first
// write marks the store `merge=union` in .gitattributes, and the fold counts a repeated line once. When they
// closed one entry in different ways, the first answer counts, a superseded entry stays superseded, and `list`
// prints each later one as a conflict.
//
// Exit codes: 0 done; 2 usage error or a refused write (unknown id, a second answer).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../../code-health/scripts/main.mjs";

export const STORE = ".shark/decisions.jsonl";
const ATTRIBUTE = `${STORE} merge=union`;
const FORMAT = 1;
const OPEN = new Set(["open", "default"]);

class UsageError extends Error {}

/** The repository root of `cwd`, or `cwd` outside a repository. */
function rootOf(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return cwd;
  }
}

const today = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");
const newId = () => `D-${today()}-${randomBytes(2).toString("hex")}`;

/** Each event of the store applied in order: { decisions (oldest first), broken (1-based line numbers) }. */
export function fold(text) {
  const byId = new Map();
  const seen = new Set();
  const broken = [];
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "" || seen.has(line)) return;
    seen.add(line);
    try {
      apply(byId, JSON.parse(line));
    } catch {
      broken.push(i + 1);
    }
  });
  return { decisions: [...byId.values()], broken };
}

const STATUS_OF = { answer: "answered", withdraw: "withdrawn" };

function apply(byId, e) {
  if (typeof e?.id !== "string" || typeof e.op !== "string") throw new Error("not an event");
  if (e.op === "ask" || e.op === "decide") opened(byId, e);
  else closed(byId.get(e.id), e);
}

/** An `ask` or a `decide`: a new entry; with `supersedes`, the old entry links to it. */
function opened(byId, e) {
  const { v, op, answer, by, ...rest } = e;
  const status = op === "decide" ? "decided" : e.default ? "default" : "open";
  byId.set(e.id, { ...rest, status, ...(op === "decide" ? { answer, by } : {}) });
  const old = e.supersedes ? byId.get(e.supersedes) : undefined;
  if (old) Object.assign(old, { status: "superseded", supersededBy: e.id });
}

const CLOSED = new Set(["answered", "withdrawn"]);
const OP_OF = { answered: "answer", withdrawn: "withdraw" };

/** The time of an event in ms, or Infinity when `at` is missing or not a time: such a line counts as later. */
const timeOf = (at) => (typeof at === "string" && !Number.isNaN(Date.parse(at)) ? Date.parse(at) : Infinity);

/** What an `answer` or `withdraw` carries, as the fields of an entry. */
const detailOf = (op, e) => (op === "answer" ? { answer: e.answer, by: e.by } : { reason: e.reason });

/**
 * An `answer` or a `withdraw` of an entry; an event for an unknown entry is ignored. The earliest one counts (owner
 * decision 0103, by `at` and not by line order, because a union merge puts the current branch first); equal times
 * keep the line order. On an entry that is decided or superseded, or that an earlier event already closed, the other
 * event changes nothing and is kept in `conflicts`, so `list` can show it.
 */
function closed(d, e) {
  if (d === undefined || !STATUS_OF[e.op]) return;
  const open = OPEN.has(d.status);
  const earlier = CLOSED.has(d.status) && timeOf(e.at) < timeOf(d.answeredAt);
  if (!open && !earlier) {
    (d.conflicts ??= []).push({ op: e.op, at: e.at, ...detailOf(e.op, e) });
    return;
  }
  if (earlier) {
    const { answer, by, reason, answeredAt: at } = d;
    (d.conflicts ??= []).push({ op: OP_OF[d.status], at, ...detailOf(OP_OF[d.status], { answer, by, reason }) });
    for (const key of ["answer", "by", "reason"]) delete d[key];
  }
  Object.assign(d, { status: STATUS_OF[e.op], answeredAt: e.at, ...detailOf(e.op, e) });
}

function readStore(root) {
  const file = join(root, STORE);
  return fold(existsSync(file) ? readFileSync(file, "utf8") : "");
}

/** The store marked `merge=union`, so two branches that append both keep their lines. */
function ensureUnionMerge(root) {
  const file = join(root, ".gitattributes");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.split("\n").some((l) => l.trim() === ATTRIBUTE)) return;
  const head = "# shark decisions store: append-only, so a merge keeps the lines of both sides.";
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${head}\n${ATTRIBUTE}\n`);
}

function append(root, event) {
  const file = join(root, STORE);
  mkdirSync(dirname(file), { recursive: true });
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  ensureUnionMerge(root);
  appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${JSON.stringify({ v: FORMAT, at: new Date().toISOString(), ...event })}\n`);
}

function need(value, name) {
  if (typeof value !== "string" || value.trim() === "") throw new UsageError(`--${name} is required`);
  return value.trim();
}

function existing(root, id) {
  const d = readStore(root).decisions.find((x) => x.id === id);
  if (d === undefined) throw new UsageError(`no decision ${id} in ${STORE}`);
  return d;
}

function checkSupersedes(root, id) {
  if (id !== undefined) existing(root, id);
}

const COMMANDS = {
  ask(root, pos, opt) {
    checkSupersedes(root, opt.supersedes);
    const id = newId();
    const event = { id, op: "ask", question: need(opt.question, "question"), options: opt.option ?? [], recommend: opt.recommend, scope: opt.scope, default: opt.default === true || undefined, supersedes: opt.supersedes };
    append(root, event);
    return id;
  },
  answer(root, [id], opt) {
    const d = existing(root, need(id, "id"));
    if (!OPEN.has(d.status)) throw new UsageError(`${id} is already ${d.status}; record a new decision with decide --supersedes ${id}`);
    append(root, { id, op: "answer", answer: need(opt.answer, "answer"), by: opt.by ?? "owner" });
    return id;
  },
  decide(root, pos, opt) {
    checkSupersedes(root, opt.supersedes);
    const id = newId();
    append(root, { id, op: "decide", question: need(opt.question, "question"), answer: need(opt.answer, "answer"), by: opt.by ?? "owner", scope: opt.scope, supersedes: opt.supersedes });
    return id;
  },
  withdraw(root, [id], opt) {
    const d = existing(root, need(id, "id"));
    if (!OPEN.has(d.status)) throw new UsageError(`${id} is ${d.status}, not open`);
    append(root, { id, op: "withdraw", reason: need(opt.reason, "reason") });
    return id;
  },
  list(root, pos, opt) {
    const { decisions, broken } = readStore(root);
    if (broken.length) process.stderr.write(`decisions: skipped broken line(s) ${broken.join(", ")} of ${STORE}\n`);
    const shown = opt.open ? decisions.filter((d) => OPEN.has(d.status)) : decisions;
    return opt.json ? JSON.stringify(shown) : shown.map(listed).join("\n");
  },
  questions(root, pos, opt) {
    if (opt.json !== true) throw new UsageError("questions needs --json");
    return JSON.stringify(questionsOf(readStore(root).decisions));
  },
  render(root) {
    return renderMarkdown(readStore(root).decisions);
  },
};

/** The format of an id that `ask` and `decide` make: `D-<date>-<4 hex>`. */
const STORE_ID = /^D-\d{8}-[0-9a-f]{4}$/;

/** The open entries as `{ id, text, isDefault, recommend? }`, oldest first. An id of another format is no question. */
export function questionsOf(decisions) {
  return decisions
    .filter((d) => OPEN.has(d.status) && STORE_ID.test(d.id) && typeof d.question === "string")
    .map((d) => ({ id: d.id, text: d.question, isDefault: d.status === "default", ...(d.recommend ? { recommend: d.recommend } : {}) }));
}

/** One decision for `list`: its line, then one line for each later event that the first one overruled. */
function listed(d) {
  const line = `${d.id}  ${d.status.padEnd(10)}  ${d.question}${d.answer ? `  -> ${d.answer}` : ""}`;
  const conflicts = (d.conflicts ?? []).map((c) => `    conflict: ${c.op} "${c.answer ?? c.reason}"${c.by ? ` by ${c.by}` : ""} at ${c.at} came after the ${d.status} state and was ignored`);
  return [line, ...conflicts].join("\n");
}

const cell = (s) => String(s ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");

/** The store as Markdown for people: the open questions, then the decisions, newest first. */
export function renderMarkdown(decisions) {
  const open = decisions.filter((d) => OPEN.has(d.status));
  const done = decisions.filter((d) => !OPEN.has(d.status)).reverse();
  const ask = (d) => `- **${d.id}** ${d.question}${d.recommend ? ` Recommended: ${d.recommend}.` : ""}${d.status === "default" ? " (taken by default, owner to confirm)" : ""}`;
  const row = (d) => `| ${d.id} | ${(d.answeredAt ?? d.at ?? "").slice(0, 10)} | ${cell(d.question)} | ${cell(d.answer ?? d.reason ?? "")}${d.supersededBy ? ` (superseded by ${d.supersededBy})` : ""} |`;
  return [
    `<!-- Generated from ${STORE} by decisions.mjs render. Do not edit: record with decisions.mjs. -->`,
    "",
    "## Waiting on the user",
    "",
    open.length ? open.map(ask).join("\n") : "No open questions.",
    "",
    "## Decisions",
    "",
    "| ID | Date | Decision | Answer |",
    "| --- | --- | --- | --- |",
    ...done.map(row),
  ].join("\n");
}

const REPEATED = new Set(["option"]);
const FLAGS = new Set(["default", "open", "json"]);

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (FLAGS.has(a.slice(2))) opt[a.slice(2)] = true;
    else if (REPEATED.has(a.slice(2))) (opt[a.slice(2)] ??= []).push(argv[++i]);
    else opt[a.slice(2)] = argv[++i];
  }
  return { pos, opt };
}

export function main(argv, cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const fn = COMMANDS[command];
  if (fn === undefined) throw new UsageError(`usage: decisions.mjs ask|answer|decide|withdraw|list|questions|render (see the header of ${import.meta.url})`);
  const { pos, opt } = parseArgs(rest);
  return fn(rootOf(cwd), pos, opt);
}

if (isMain(import.meta.url)) {
  try {
    const out = main(process.argv.slice(2));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`decisions: ${error.message}\n`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
