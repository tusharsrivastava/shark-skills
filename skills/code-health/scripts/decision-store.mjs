// The reader of the decisions store (`.shark/decisions.jsonl`): the fold of its events into the decisions. One owner
// for each reader of the kit; skills/handoff/scripts/decisions.mjs is the only writer and the command line.

export const STORE = ".shark/decisions.jsonl";
export const OPEN = new Set(["open", "default"]);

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
