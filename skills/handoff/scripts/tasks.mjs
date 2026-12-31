#!/usr/bin/env node
// The task store: the Next, Queue and Backlog items of the handoff, in one committed, append-only JSONL file at the
// repository root (`.shark/tasks.jsonl`, D-20261202-e9eb). Write it only with this script; the code-health grade, the
// commit gate and the shark-overdrive side pane read it.
//
//   tasks.mjs add --list next|queue|backlog --title <text> [--detail <text>] [--path <path>]... [--ref <id>]... [--top]
//                                             print the new id. A queue item needs --detail: its failure.
//                                             --path: a file or a folder that the item finishes (the commit gate
//                                             compares it with the committed files); --ref: a decision id.
//   tasks.mjs edit <id> [--title <text>] [--detail <text>] [--path <path>]... [--ref <id>]...
//   tasks.mjs move <id> --list next|queue|backlog [--top]
//   tasks.mjs start <id>                                     work on the item starts: it goes to the top of Next,
//                                             marked started. Run it before the work. A second start writes nothing.
//   tasks.mjs stop <id> --reason <text>                      the work pauses: the item stays in Next, not started
//   tasks.mjs close <id> --reason <text> [--commit <sha>]    the item is done; an item never started gets a start
//                                             line first, so the history shows the work
//   tasks.mjs drop <id> --reason <text>                      the owner dropped it, or it no longer matters
//   tasks.mjs judge <id> --release blocks|later --reason <text> [--by owner]
//                                             whether an open Todo or Backlog item is a missing feature of the
//                                             release (the ship status). The model judges; the owner's judgement wins.
//   tasks.mjs list [--open] [--json]                         the items in list order
//   tasks.mjs render                                         Markdown for people: Next, Queue, Backlog (open items)
//
// Two branches that both append merge cleanly: the first write marks the store `merge=union` in .gitattributes, and
// the fold counts a repeated line once.
//
// Exit codes: 0 done; 2 usage error or a refused write (unknown id, an item that is not open).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../../code-health/scripts/main.mjs";
import { LISTS, openTasks, readTasks, TASKS_STORE } from "../../code-health/scripts/health.mjs";

const ATTRIBUTE = `${TASKS_STORE} merge=union`;
const FORMAT = 1;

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
const newId = () => `T-${today()}-${randomBytes(2).toString("hex")}`;

/** The store marked `merge=union`, so two branches that append both keep their lines. */
function ensureUnionMerge(root) {
  const file = join(root, ".gitattributes");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.split("\n").some((l) => l.trim() === ATTRIBUTE)) return;
  const head = "# shark task store: append-only, so a merge keeps the lines of both sides.";
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${head}\n${ATTRIBUTE}\n`);
}

function append(root, event) {
  const file = join(root, TASKS_STORE);
  mkdirSync(dirname(file), { recursive: true });
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  ensureUnionMerge(root);
  const line = JSON.stringify({ v: FORMAT, at: new Date().toISOString(), ...withoutEmpty(event) });
  appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
}

const withoutEmpty = (event) => Object.fromEntries(Object.entries(event).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)));

function need(value, name) {
  if (typeof value !== "string" || value.trim() === "") throw new UsageError(`--${name} is required`);
  return value.trim();
}

function listOf(value) {
  const list = need(value, "list");
  if (!LISTS.includes(list)) throw new UsageError(`--list must be one of ${LISTS.join(", ")}`);
  return list;
}

/** A path relative to the root, without a leading ./ and a :line. */
const cleanPath = (p) => p.trim().replace(/^\.\//, "").replace(/:\d+(:\d+)?$/, "");

/** The open item with this id; a usage error when there is none. */
function openItem(root, id) {
  const task = readTasks(root).tasks.find((t) => t.id === need(id, "id"));
  if (task === undefined) throw new UsageError(`no item ${id} in ${TASKS_STORE}`);
  if (task.status !== "open") throw new UsageError(`${id} is already ${task.status}`);
  return task;
}

const RELEASES = ["blocks", "later"];

const fields = (opt) => ({ title: opt.title?.trim(), detail: opt.detail?.trim(), paths: opt.path?.map(cleanPath), refs: opt.ref });

const COMMANDS = {
  add(root, pos, opt) {
    const list = listOf(opt.list);
    if (list === "queue" && !opt.detail?.trim()) throw new UsageError("--detail is required for a queue item: its failure");
    const id = newId();
    append(root, { id, op: "add", list, ...fields(opt), title: need(opt.title, "title"), top: opt.top === true || undefined });
    return id;
  },
  edit(root, [id], opt) {
    openItem(root, id);
    append(root, { id, op: "edit", ...fields(opt) });
    return id;
  },
  move(root, [id], opt) {
    openItem(root, id);
    append(root, { id, op: "move", list: listOf(opt.list), top: opt.top === true || undefined });
    return id;
  },
  start(root, [id]) {
    if (openItem(root, id).started === undefined) append(root, { id, op: "start" });
    return id;
  },
  stop(root, [id], opt) {
    if (openItem(root, id).started === undefined) throw new UsageError(`${id} is not started`);
    append(root, { id, op: "stop", reason: need(opt.reason, "reason") });
    return id;
  },
  close(root, [id], opt) {
    const reason = need(opt.reason, "reason");
    if (openItem(root, id).started === undefined) append(root, { id, op: "start" });
    append(root, { id, op: "close", reason, commit: opt.commit });
    return id;
  },
  judge(root, [id], opt) {
    openItem(root, id);
    const release = need(opt.release, "release");
    if (!RELEASES.includes(release)) throw new UsageError(`--release must be one of ${RELEASES.join(", ")}`);
    append(root, { id, op: "judge", release, reason: need(opt.reason, "reason"), by: opt.by === "owner" ? "owner" : "model" });
    return id;
  },
  drop(root, [id], opt) {
    openItem(root, id);
    append(root, { id, op: "drop", reason: need(opt.reason, "reason") });
    return id;
  },
  list(root, pos, opt) {
    const { tasks, broken } = readTasks(root);
    if (broken.length) process.stderr.write(`tasks: skipped broken line(s) ${broken.join(", ")} of ${TASKS_STORE}\n`);
    const shown = opt.open ? tasks.filter((t) => t.status === "open") : tasks;
    return opt.json ? JSON.stringify(shown) : shown.map((t) => `${t.id}  ${t.list.padEnd(7)}  ${stateOf(t).padEnd(7)}  ${t.title}`).join("\n");
  },
  render(root) {
    return renderTasks(readTasks(root).tasks);
  },
};

const stateOf = (t) => (t.status === "open" && t.started ? "started" : t.status);

const TITLES = { next: "Next", queue: "Queue", backlog: "Backlog" };

/** One open item as a Markdown list line. */
function itemLine(t, i) {
  const paths = t.paths?.length ? ` (${t.paths.map((p) => `\`${p}\``).join(", ")})` : "";
  return `${i + 1}. **${t.title}**${t.started ? " (started)" : ""}${t.detail ? `: ${t.detail}` : ""}${paths} \`${t.id}\``;
}

/** The open items as Markdown for people: one section for each list. */
export function renderTasks(tasks) {
  const section = (list) => {
    const items = openTasks(tasks, list);
    return [`## ${TITLES[list]}`, "", items.length ? items.map(itemLine).join("\n") : "None.", ""];
  };
  return [`<!-- Generated from ${TASKS_STORE} by tasks.mjs render. Do not edit: record with tasks.mjs. -->`, "", ...LISTS.flatMap(section)].join("\n").trim();
}

const REPEATED = new Set(["path", "ref"]);
const FLAGS = new Set(["open", "json", "top"]);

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
  if (fn === undefined) throw new UsageError(`usage: tasks.mjs add|edit|move|start|stop|close|drop|judge|list|render (see the header of ${import.meta.url})`);
  const { pos, opt } = parseArgs(rest);
  return fn(rootOf(cwd), pos, opt);
}

if (isMain(import.meta.url)) {
  try {
    const out = main(process.argv.slice(2));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`tasks: ${error.message}\n`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
