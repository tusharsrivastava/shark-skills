// The task store: the Next, Queue and Backlog items of the handoff, in one committed, append-only JSONL file at the
// repository root (`.shark/tasks.jsonl`, D-20261202-e9eb). skills/handoff/scripts/tasks.mjs is its only writer; this
// file reads it. One line is one event; the state of an item is the fold of its events.
//
// Events: add { list, title, detail?, paths?, refs?, top? }, edit { title?, detail?, paths?, refs? },
// move { list, top? }, start {}, stop { reason }, close { reason, commit? }, drop { reason }, judge { release, reason, by }.
// Each has v, at, id and op. A judge event says whether an open item is a missing feature of the release
// (D-20261203-e2ee). A start event moves the item to the top of Next and marks it started; stop clears the mark
// (D-20261216-56cc).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TASKS_STORE = ".shark/tasks.jsonl";
export const LISTS = ["next", "queue", "backlog"];
const EDITABLE = ["title", "detail", "paths", "refs"];

/** Each event of the store applied in order: { tasks (in list order), broken (1-based line numbers) }. */
export function foldTasks(text) {
  const byId = new Map();
  const seen = new Set();
  const broken = [];
  let rank = 0;
  const top = () => Math.min(0, ...[...byId.values()].map((t) => t.rank)) - 1;
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "" || seen.has(line)) return;
    seen.add(line);
    try {
      rank += 1;
      applyEvent(byId, JSON.parse(line), () => rank, top);
    } catch {
      broken.push(i + 1);
    }
  });
  const tasks = [...byId.values()].sort((a, b) => a.rank - b.rank).map(({ rank: _, ...t }) => t);
  return { tasks, broken };
}

/** What each event that is not `add` does to an open item. */
const CHANGES = {
  edit: (task, e) => Object.fromEntries(EDITABLE.filter((key) => e[key] !== undefined).map((key) => [key, e[key]])),
  move: (task, e, rankOf) => ({ list: e.list, rank: rankOf(e) }),
  start: (task, e, rankOf) => ({ list: "next", rank: rankOf({ top: true }), started: { at: e.at } }),
  stop: () => ({ started: undefined }),
  close: (task, e) => ({ status: "closed", endedAt: e.at, reason: e.reason, ...(e.commit ? { commit: e.commit } : {}) }),
  drop: (task, e) => ({ status: "dropped", endedAt: e.at, reason: e.reason }),
  judge: (task, e) => ({ judged: { ...task.judged, [e.by === "owner" ? "owner" : "model"]: { release: e.release, reason: e.reason, at: e.at } } }),
};

/**
 * Whether an item blocks the release: the owner's judgement, else the model's.
 *
 * @param {object} task An item of the store.
 * @returns {"blocks" | "later" | null} Null when no one judged it.
 */
export const releaseOf = (task) => task.judged?.owner?.release ?? task.judged?.model?.release ?? null;

/** Applies one event. An event for an unknown item, or for an item that is not open, changes nothing. */
function applyEvent(byId, e, next, top) {
  if (typeof e?.id !== "string" || typeof e.op !== "string") throw new Error("not an event");
  const rankOf = (event) => (event.top ? top() : next());
  if (e.op === "add") {
    byId.set(e.id, added(e, rankOf(e)));
    return;
  }
  const task = byId.get(e.id);
  if (task?.status !== "open" || !CHANGES[e.op]) return;
  for (const [key, value] of Object.entries(CHANGES[e.op](task, e, rankOf))) {
    if (value === undefined) delete task[key];
    else task[key] = value;
  }
}

/** A new item from its `add` event, with only the fields that it has. */
function added(e, rank) {
  const task = { id: e.id, list: e.list, title: e.title, status: "open", at: e.at, rank };
  for (const key of ["detail", "paths", "refs"]) if (e[key] !== undefined && e[key] !== null) task[key] = e[key];
  return task;
}

/** The store of a repository, folded. */
export function readTasks(root) {
  const file = join(root, TASKS_STORE);
  return foldTasks(existsSync(file) ? readFileSync(file, "utf8") : "");
}

/** The open items of one list, in order. */
export const openTasks = (tasks, list) => tasks.filter((t) => t.status === "open" && t.list === list);

/** Whether a path names a file, or a folder of it. */
const covers = (path, file) => file === path || file.startsWith(`${path.replace(/\/$/, "")}/`);

/**
 * The open items that a commit touches: a path of the item covers a committed file, or a decision id of the item is in
 * the added text of the commit. Each with `why`: the files, or the ids, that matched.
 */
export function touchedTasks(tasks, files, added) {
  return tasks
    .filter((t) => t.status === "open")
    .map((t) => {
      const byPath = files.filter((f) => (t.paths ?? []).some((p) => covers(p, f)));
      const byRef = (t.refs ?? []).filter((id) => added.includes(id));
      return { id: t.id, list: t.list, title: t.title, why: [...byPath, ...byRef] };
    })
    .filter((t) => t.why.length > 0);
}

/** One item as the side pane shows it: its title, then its detail. */
export const taskText = (t) => (t.detail ? `${t.title}: ${t.detail}` : t.title);
