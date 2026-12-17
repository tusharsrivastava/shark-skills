#!/usr/bin/env node
// The thread service of the Slack channel: the rules on the thread store. The store is one append-only JSONL file
// (`SLACK_HOME/threads.jsonl`); one line is one event `{ v, at, type, ... }`, and the state is the fold of the events.
// The daemon calls the functions below and is the only writer; this CLI only reads.
//
//   threads.mjs list [--json] [--store <path>]        the requests and escalations, oldest first
//   threads.mjs show <id> [--store <path>]            one request (R-...) or escalation (E-...) as JSON
//   threads.mjs sessions [--json] [--store <path>]    the registered sessions and their state
//
// `--store` defaults to `$SHARK_SLACK_HOME/threads.jsonl`, else `~/Library/Application Support/shark-slack/threads.jsonl`.
// Approval and grant exist only as a reply of a Slack event (`onThreadReply`): the approver check reads the event's
// `user` field. No other function approves, and the CLI has no write command. Two branches that append merge
// cleanly (`merge=union`): the fold counts a repeated line once and keeps a broken line out of the state.
//
// Request states: new -> triaged-wait -> approved -> working -> done; or denied, ignored, expired.
// A function that changes the store returns what it did; none of them logs.
//
// Exit codes: 0 done; 2 usage error or an unknown id.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROTOCOL = 1;
const FORMAT = 1;
const TEXT_LIMIT = 3500;
export const EXPIRY_MS = 24 * 3600e3;
export const DEFAULT_PARALLEL = 2;

/**
 * Reads the limit of requests that one session works on at the same time.
 *
 * @param limit - The setting value, or undefined when it is absent.
 * @returns The default 2 for an absent value; else the whole number, at least 1.
 */
export const parallelLimit = (limit) => (limit === undefined ? DEFAULT_PARALLEL : Math.max(1, Math.floor(Number(limit)) || 1));

const workingOf = (state, session) => Object.values(state.requests).filter((r) => r.state === "working" && r.claimedBy === session).length;

const TYPES = new Set([
  "post", "triaged", "approved", "claimed", "released", "done", "expired", "escalated",
  "reply", "granted", "grant-used", "period", "session", "cursor",
]);
const KINDS = new Set(["bug", "enhancement", "feature", "unrelated", "unsafe", "major"]);
const VERDICTS = new Set(["ask", "deny", "ignore"]);
const DENIAL_OF_KIND = { feature: "new feature request", major: "needs a major architecture change", unsafe: "not safe to build" };
const WAITING = new Set(["new", "triaged-wait"]);
const OPEN_FOR_WORK = new Set(["approved", "working"]);

/** An error with a code that a caller can switch on; the message names the IDs. */
export class ThreadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class UsageError extends Error {}

const cut = (text) => String(text ?? "").slice(0, TEXT_LIMIT);

/**
 * The folder of the Slack files: `SHARK_SLACK_HOME`, else the shark-slack folder in Application Support.
 *
 * @param env - The process environment.
 */
export function slackHome(env = process.env) {
  return env.SHARK_SLACK_HOME || join(homedir(), "Library", "Application Support", "shark-slack");
}

/**
 * Opens a thread store on a file path. The file and its folder are made at the first write.
 *
 * @param path - The path of `threads.jsonl`.
 * @param options - `clock` returns a `Date`; tests pass their own.
 */
export function openStore(path, { clock = () => new Date() } = {}) {
  return { path, clock, last: lastWrittenAt(path) };
}

/** Gives the time of the last event in the file in milliseconds, or 0 when the file has none. */
function lastWrittenAt(path) {
  if (!existsSync(path)) return 0;
  const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "");
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const at = Date.parse(JSON.parse(lines[i]).at);
      if (Number.isFinite(at)) return at;
    } catch {}
  }
  return 0;
}

/**
 * Appends one event to the store and returns the line as written.
 *
 * @param store - The store from `openStore`.
 * @param event - An event with a known `type`. The service sets `v` and `at`; `at` rises on each write.
 * @throws {ThreadError} `unknown-type`: the type is not in the contract.
 */
export function record(store, event) {
  if (!TYPES.has(event?.type)) throw new ThreadError("unknown-type", `unknown event type ${JSON.stringify(event?.type)}`);
  const { type, ...fields } = event;
  delete fields.v;
  delete fields.at;
  store.last = Math.max(store.clock().getTime(), store.last + 1);
  const line = { v: FORMAT, at: new Date(store.last).toISOString(), type, ...fields };
  mkdirSync(dirname(store.path), { recursive: true, mode: 0o700 });
  appendFileSync(store.path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  return line;
}

/**
 * The state of the store: requests, escalations, sessions, periods, cursors and replies, plus the 1-based numbers
 * of the lines that are not events.
 *
 * @param store - The store from `openStore`.
 */
export function fold(store) {
  const state = { requests: {}, escalations: {}, sessions: {}, periods: {}, cursors: {}, replies: [], broken: [] };
  const text = existsSync(store.path) ? readFileSync(store.path, "utf8") : "";
  const seen = new Set();
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "" || seen.has(line)) return;
    seen.add(line);
    try {
      const event = JSON.parse(line);
      if (typeof event?.type !== "string") throw new Error("not an event");
      APPLY[event.type]?.(state, event);
    } catch {
      state.broken.push(i + 1);
    }
  });
  return state;
}

/**
 * The text that names why a triage is a denial, or null when the triage asks for approval.
 *
 * @param triage - A stored triage.
 */
export function denialOf(triage) {
  if (triage.verdict !== "deny") return null;
  if (DENIAL_OF_KIND[triage.kind]) return DENIAL_OF_KIND[triage.kind];
  if (triage.safe === false) return DENIAL_OF_KIND.unsafe;
  if (triage.related === false) return "not related to this repository's work";
  return "declined by triage";
}

/**
 * The key of a tool input in an escalation: sha256 of the canonical JSON (object keys sorted).
 *
 * @param input - The tool input, any JSON value.
 * @returns A 64-character hex string.
 */
export function inputKey(input) {
  return createHash("sha256").update(canonical(input)).digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const STATE_OF_VERDICT = { ask: "triaged-wait", deny: "denied", ignore: "ignored" };

const APPLY = {
  post(state, e) {
    if (state.requests[e.request]) return;
    state.requests[e.request] = {
      id: e.request, repo: e.repo, channel: e.channel, thread: e.thread, user: e.user, text: e.text, postedAt: e.at,
      state: "new", triage: null, denial: null, approver: null, notes: null, claimedBy: null, freed: false, waitsFor: null, summary: null,
    };
  },
  triaged(state, e) {
    const r = state.requests[e.request];
    if (!r) return;
    const { kind, related, safe, estimate, reason, name = "", verdict } = e;
    r.triage = { kind, related, safe, estimate, reason, name, verdict };
    r.denial = denialOf(r.triage);
    r.state = STATE_OF_VERDICT[verdict] ?? "triaged-wait";
    Object.assign(r, { approver: null, notes: null, claimedBy: null, freed: false });
  },
  approved(state, e) {
    const r = state.requests[e.request];
    if (r?.state !== "triaged-wait") return;
    Object.assign(r, { state: "approved", approver: e.user, notes: e.notes ?? "" });
  },
  claimed(state, e) {
    const target = e.request ?? e.escalation;
    const holder = state.requests[e.request] ?? state.escalations[e.escalation];
    if (!holder) return;
    holder.claimedBy = e.session;
    if (e.request) Object.assign(holder, { state: "working", freed: false, waitsFor: null });
    for (const reply of state.replies) if (reply.id === target) reply.unread = false;
  },
  released(state, e) {
    const holder = state.requests[e.request] ?? state.escalations[e.escalation];
    if (holder?.claimedBy !== e.session) return;
    holder.claimedBy = null;
    if (e.request && holder.state === "working" && e.why !== "done") Object.assign(holder, { state: "approved", freed: true, waitsFor: e.waitsFor ?? null });
  },
  done(state, e) {
    const r = state.requests[e.request];
    if (r) Object.assign(r, { state: "done", summary: e.summary ?? "", claimedBy: null });
  },
  expired(state, e) {
    const r = state.requests[e.request];
    if (r && WAITING.has(r.state)) r.state = "expired";
  },
  escalated(state, e) {
    const { v, at, type, escalation, ...rest } = e;
    state.escalations[escalation] = { id: escalation, ...rest, request: e.request ?? null, at, status: "open", claimedBy: null, grantedBy: null };
  },
  reply(state, e) {
    const holder = e.target === "request" ? state.requests[e.id] : e.target === "escalation" ? state.escalations[e.id] : null;
    const unread = holder ? holder.claimedBy === null : false;
    const { channel, thread, user, text, ts, target, id } = e;
    state.replies.push({ channel, thread, user, text, ts, target, id, unread });
  },
  granted(state, e) {
    const esc = state.escalations[e.escalation];
    if (esc?.status === "open") Object.assign(esc, { status: "granted", grantedBy: e.user });
  },
  "grant-used"(state, e) {
    const esc = state.escalations[e.escalation];
    if (esc?.status === "granted") esc.status = "used";
  },
  period(state, e) {
    state.periods[e.since] = { since: e.since, channel: e.channel, thread: e.thread };
  },
  session(state, e) {
    const status = { register: "live", deregister: "deregistered", dead: "dead" }[e.event];
    if (!status) return;
    const old = state.sessions[e.session];
    state.sessions[e.session] = { session: e.session, repo: e.repo ?? old?.repo ?? null, pid: e.pid ?? old?.pid ?? null, status, at: e.at };
  },
  cursor(state, e) {
    state.cursors[e.channel] = e.ts;
  },
};

function requestOrThrow(state, id) {
  const r = state.requests[id];
  if (!r) throw new ThreadError("unknown-request", `request ${id} is not in the store`);
  return r;
}

function newId(prefix, store, taken) {
  let ms = store.clock().getTime();
  while (taken[`${prefix}-${ms.toString(36)}`]) ms += 1;
  return `${prefix}-${ms.toString(36)}`;
}

/**
 * Stores a new post as a request in state `new`. The same channel and thread seen again gives the first request.
 *
 * @param store - The store from `openStore`.
 * @param post - `repo`, `channel`, `thread` (the Slack ts of the post), `user`, `text`.
 * @returns `{ request, duplicate }`.
 */
export function onPost(store, { repo, channel, thread, user, text }) {
  const state = fold(store);
  const same = Object.values(state.requests).find((r) => r.channel === channel && r.thread === thread);
  if (same) return { request: same.id, duplicate: true };
  const request = newId("R", store, state.requests);
  record(store, { type: "post", request, repo, channel, thread, user, text: cut(text) });
  return { request, duplicate: false };
}

/**
 * Gives the posts of a repository that no session has triaged, oldest first.
 *
 * @param store - The store from `openStore`.
 * @param repo - The absolute path of the repository.
 * @returns The requests in state `new`, in the order of their Slack ts.
 */
export function untriaged(store, repo) {
  return Object.values(fold(store).requests)
    .filter((r) => r.state === "new" && r.repo === repo)
    .sort((a, b) => Number(a.thread) - Number(b.thread));
}

function effectiveVerdict({ kind, related, safe, verdict }) {
  if (kind === "unrelated") return "ignore";
  if (DENIAL_OF_KIND[kind] || related === false || safe === false) return "deny";
  return verdict;
}

/**
 * Stores the triage of a request. The kind and the flags can only make the verdict stricter than the model's.
 *
 * @param store - The store from `openStore`.
 * @param triage - `request`, `kind`, `related`, `safe`, `estimate`, `reason`, `name` (a short title; kept as one line of at most 60 characters), `verdict`.
 * @returns `{ request, verdict, state, denial }`; `denial` names the reason of a denial, else null.
 * @throws {ThreadError} `unknown-request`, `bad-triage`.
 */
export function onTriage(store, { request, kind, related, safe, estimate, reason, name, verdict }) {
  const r = requestOrThrow(fold(store), request);
  if (!KINDS.has(kind) || !VERDICTS.has(verdict)) {
    throw new ThreadError("bad-triage", `triage of ${request}: kind ${JSON.stringify(kind)} or verdict ${JSON.stringify(verdict)} is not allowed`);
  }
  if (!WAITING.has(r.state)) throw new ThreadError("bad-triage", `triage of ${request}: the request is ${r.state}`);
  const final = effectiveVerdict({ kind, related, safe, verdict });
  record(store, { type: "triaged", request, kind, related, safe, estimate, reason: cut(reason), name: nameOf(name), verdict: final });
  const stored = fold(store).requests[request];
  return { request, verdict: final, state: stored.state, denial: stored.denial };
}

const APPROVED_WORD = /^\s*approved\b[\s:,.;-]*/i;
const RETRIAGE_WORD = /^\s*retriage\b[\s:,.;-]*/i;
const YES_WORD = /^\s*yes\b[\s.!]*$/i;

const latestOpenEscalation = (state, channel, thread) =>
  Object.values(state.escalations).filter((e) => e.status === "open" && e.channel === channel && e.thread === thread).at(-1);

/**
 * Applies a reply of a thread. The approver check reads `user`, the Slack event field, never the text.
 *
 * @param store - The store from `openStore`.
 * @param event - `channel`, `thread`, `user`, `text`, `ts`.
 * @param rules - `approvers` (user IDs who approve) and `allow` (user IDs who answer escalations). An empty list accepts nobody.
 * @returns `{ kind }` with kind `approved`, `not-approver`, `retriage`, `direction`, `granted`, `orphan` or `ignored`,
 *   and the IDs of the target. `direction` and `granted` carry `sessionGone` when no live session holds the target.
 */
export function onThreadReply(store, event, { approvers = [], allow = [] } = {}) {
  const { channel, thread, user, ts } = event;
  const state = fold(store);
  if (state.replies.some((r) => r.channel === channel && r.ts === ts)) return { kind: "ignored", reason: "duplicate" };
  const request = Object.values(state.requests).find((r) => r.channel === channel && r.thread === thread);
  const escalation = latestOpenEscalation(state, channel, thread);
  const period = Object.values(state.periods).find((p) => p.channel === channel && p.thread === thread);
  if (!request && !escalation && !period) return { kind: "orphan" };
  const isApprover = approvers.includes(user);
  if (request && WAITING.has(request.state)) return replyToWaitingRequest(store, event, request, isApprover);
  return replyToOpenThread(store, event, { request, escalation, period }, { isApprover, isOwner: allow.includes(user) });
}

function replyToWaitingRequest(store, { channel, thread, user, text, ts }, request, isApprover) {
  if (APPROVED_WORD.test(text)) {
    if (!isApprover || request.state !== "triaged-wait") return { kind: isApprover ? "ignored" : "not-approver", request: request.id, user };
    const notes = cut(text.replace(APPROVED_WORD, ""));
    record(store, { type: "approved", request: request.id, user, notes });
    return { kind: "approved", request: request.id, user, notes };
  }
  if (!isApprover) return { kind: "ignored", reason: "not-approver" };
  const context = cut(text.replace(RETRIAGE_WORD, ""));
  if (context) record(store, { type: "reply", channel, thread, user, text: context, ts, target: "request", id: request.id });
  return { kind: "retriage", request: request.id, context };
}

function replyToOpenThread(store, event, { request, escalation, period }, { isApprover, isOwner }) {
  if (APPROVED_WORD.test(event.text)) return { kind: "ignored", reason: "already-handled" };
  if (YES_WORD.test(event.text) && escalation && escalation.kind !== "question") return grantEscalation(store, event.user, escalation, isOwner);
  if (escalation) return directReply(store, event, { target: "escalation", id: escalation.id, holder: escalation, allowed: isOwner });
  if (request && OPEN_FOR_WORK.has(request.state)) {
    return directReply(store, event, { target: "request", id: request.id, holder: request, allowed: isApprover || isOwner });
  }
  if (period) return directReply(store, event, { target: "period", id: period.since, holder: null, allowed: isOwner });
  return { kind: "ignored", reason: request.state };
}

function grantEscalation(store, user, escalation, isOwner) {
  if (!isOwner) return { kind: "ignored", reason: "not-allowed" };
  record(store, { type: "granted", escalation: escalation.id, user });
  return { kind: "granted", escalation: escalation.id, user, sessionGone: escalation.claimedBy === null };
}

function directReply(store, { channel, thread, user, text, ts }, { target, id, holder, allowed }) {
  if (!allowed) return { kind: "ignored", reason: "not-allowed" };
  const body = cut(text);
  record(store, { type: "reply", channel, thread, user, text: body, ts, target, id });
  return { kind: "direction", target, id, user, text: body, sessionGone: holder ? holder.claimedBy === null : false };
}

function liveSession(state, session) {
  const s = state.sessions[session];
  if (s?.status !== "live") throw new ThreadError("unknown-session", `session ${session} is not registered`);
  return s;
}

/**
 * Gives a request or an escalation to one session. The same session can claim again.
 *
 * @param store - The store from `openStore`.
 * @param claimant - `target` (an `R-` or `E-` ID), `session`, and `limit` (the most requests that the session works on; no limit when absent).
 * @returns `{ claimed: true, target }`, or `{ claimed: false, by?, reason }` with reason `claimed`, `unknown-target`,
 *   `unknown-session`, `not-claimable` or `at-limit`.
 */
export function claim(store, { target, session, limit }) {
  const state = fold(store);
  const holder = state.requests[target] ?? state.escalations[target];
  if (state.sessions[session]?.status !== "live") return { claimed: false, reason: "unknown-session" };
  if (!holder) return { claimed: false, reason: "unknown-target" };
  if (holder.claimedBy === session) return { claimed: true, target };
  if (holder.claimedBy) return { claimed: false, by: holder.claimedBy, reason: "claimed" };
  const isRequest = target.startsWith("R-");
  if (isRequest ? holder.state !== "approved" : holder.status === "used") return { claimed: false, reason: "not-claimable" };
  if (isRequest && limit !== undefined && workingOf(state, session) >= parallelLimit(limit)) return { claimed: false, reason: "at-limit" };
  record(store, { type: "claimed", [isRequest ? "request" : "escalation"]: target, session });
  return { claimed: true, target };
}

function replyWantsSession(state, reply, repo, busy) {
  const isRequest = reply.target === "request";
  const holder = isRequest ? state.requests[reply.id] : state.escalations[reply.id];
  if (!holder || holder.claimedBy) return false;
  if (isRequest) return !busy && OPEN_FOR_WORK.has(holder.state) && holder.repo === repo;
  return holder.status !== "used" && state.sessions[holder.session]?.repo === repo;
}

function unreadTargets(state, repo, busy) {
  const targets = new Map();
  for (const reply of state.replies.filter((x) => x.unread && replyWantsSession(state, x, repo, busy))) targets.set(reply.id, reply.target);
  return [...targets].map(([id, target]) => ({ id, target, why: "reply" }));
}

/**
 * Picks the next work for a session and claims it. Order: a thread with an unread reply, a claim freed from a
 * dead session, a new approved request. A session that works on `limit` requests gets no other request.
 * A deferred request is offered again when the request that it waits for is no longer open.
 *
 * @param store - The store from `openStore`.
 * @param session - `session` ID, `repo` (the repository of the session) and `limit` (the most working requests; the default is 2).
 * @returns `{ target, id, why, request?, escalation?, replies }` with `why` `reply`, `freed` or `new`, or null.
 * @throws {ThreadError} `unknown-session`: the session is not registered.
 */
export function nextWork(store, { session, repo, limit }) {
  const state = fold(store);
  const mine = liveSession(state, session);
  const repository = repo ?? mine.repo;
  const requests = Object.values(state.requests);
  const busy = workingOf(state, session) >= parallelLimit(limit);
  const waits = (r) => OPEN_FOR_WORK.has(state.requests[r.waitsFor]?.state);
  const approved = busy ? [] : requests.filter((r) => r.state === "approved" && !r.claimedBy && r.repo === repository && !waits(r));
  const candidates = [
    ...unreadTargets(state, repository, busy),
    ...approved.filter((r) => r.freed).map((r) => ({ id: r.id, target: "request", why: "freed" })),
    ...approved.filter((r) => !r.freed).map((r) => ({ id: r.id, target: "request", why: "new" })),
  ];
  for (const item of candidates) {
    if (!claim(store, { target: item.id, session, limit }).claimed) continue;
    const replies = state.replies.filter((x) => x.unread && x.id === item.id).map(({ user, text, ts }) => ({ user, text, ts }));
    const after = fold(store);
    const holder = item.target === "request" ? { request: after.requests[item.id] } : { escalation: after.escalations[item.id] };
    const linked = holder.escalation?.request ? { request: after.requests[holder.escalation.request] } : {};
    return { ...item, ...holder, ...linked, replies };
  }
  return null;
}

const sameCall = (e, session, agentId, tool, key) =>
  e.session === session && (e.agentId ?? null) === (agentId ?? null) && e.tool === tool && e.inputKey === key;

/**
 * Stores an escalation in the thread of its request, else in the DM thread of the away period. The session holds
 * the claim. An identical open escalation of the same session is returned again, not stored twice.
 *
 * @param store - The store from `openStore`.
 * @param call - `session`, `agentId?`, `kind?` (`call` or `question`), `tool`, `input` (or `inputKey`), `reason`, `request?`, `since?`.
 * @returns `{ escalation, channel, thread, request, reused }`.
 * @throws {ThreadError} `unknown-request`, `unknown-session`, `no-thread`: no request and no stored period thread.
 */
export function escalate(store, { session, agentId = null, kind = "call", tool, input, inputKey: given, reason, request = null, since }) {
  const state = fold(store);
  liveSession(state, session);
  const key = given ?? inputKey(input);
  const place = request ? requestOrThrow(state, request) : state.periods[since];
  if (!place) throw new ThreadError("no-thread", `escalation of ${session} has no request and no stored thread for period ${since}`);
  const same = Object.values(state.escalations).find((e) => e.status === "open" && sameCall(e, session, agentId, tool, key));
  if (same) return { escalation: same.id, channel: same.channel, thread: same.thread, request: same.request, reused: true };
  const escalation = newId("E", store, state.escalations);
  const { channel, thread } = place;
  record(store, { type: "escalated", escalation, session, agentId, kind, tool, inputKey: key, reason: cut(reason), channel, thread, request });
  record(store, { type: "claimed", escalation, session });
  return { escalation, channel, thread, request, reused: false };
}

/**
 * Uses the one-time grant of an owner `yes` for exactly the same agent, tool and input.
 *
 * @param store - The store from `openStore`.
 * @param call - `session`, `agentId?`, `tool`, `inputKey`.
 * @returns `{ granted: true, escalation }` one time, else `{ granted: false }`.
 */
export function useGrant(store, { session, agentId = null, tool, inputKey: key }) {
  const state = fold(store);
  const grant = Object.values(state.escalations).find(
    (e) => e.status === "granted" && (e.agentId ?? null) === (agentId ?? null) && e.tool === tool && e.inputKey === key,
  );
  if (!grant) return { granted: false };
  record(store, { type: "grant-used", escalation: grant.id, session });
  return { granted: true, escalation: grant.id };
}

function sessionEvent(store, event, { session, repo, pid }) {
  record(store, { type: "session", session, repo, pid, event });
}

/**
 * Registers a session. A session that registers again becomes live again.
 *
 * @param store - The store from `openStore`.
 * @param session - `session` ID, `repo` path, `pid`.
 */
export function register(store, { session, repo, pid }) {
  sessionEvent(store, "register", { session, repo, pid });
  return { session };
}

function leave(store, event, why, { session }) {
  if (fold(store).sessions[session]?.status !== "live") return { released: [], changed: false };
  const state = fold(store);
  const held = [...Object.values(state.requests), ...Object.values(state.escalations)].filter((h) => h.claimedBy === session);
  sessionEvent(store, event, { session });
  const released = held.map((h) => {
    record(store, { type: "released", [h.id.startsWith("R-") ? "request" : "escalation"]: h.id, session, why });
    return h.id;
  });
  return { released, changed: true };
}

/**
 * Ends a session at its exit and frees its claims at once.
 *
 * @param store - The store from `openStore`.
 * @param session - `session` ID.
 * @returns `{ released, changed }`; `released` lists the IDs that are free now.
 */
export const deregister = (store, args) => leave(store, "deregister", "deregister", args);

/**
 * Marks a session dead (no heartbeat for 90 s) and frees its claims.
 *
 * @param store - The store from `openStore`.
 * @param session - `session` ID.
 * @returns `{ released, changed }`.
 */
export const markDead = (store, args) => leave(store, "dead", "dead", args);

/**
 * Ends the work of a session on a request.
 *
 * @param store - The store from `openStore`.
 * @param result - `session`, `request`, `summary`; `outcome` `deferred` with `waitsFor` (an open request ID) puts the request back to `approved`.
 * @throws {ThreadError} `not-holder`: the session does not hold the request. `bad-defer`: `waitsFor` is not another open request.
 */
const NAME_CHARS = 60;

/** Gives the first line of a text, trimmed and cut to 60 characters, as the name of a request. */
function nameOf(text) {
  const line = String(text ?? "").split("\n")[0].trim();
  return line.length > NAME_CHARS ? `${line.slice(0, NAME_CHARS - 1)}…` : line;
}

/**
 * Gives the thread note of a deferred request: the name and the id of the request that it waits for. The name is
 * the triage name, else the first line of the post.
 *
 * @param {{ id: string, text?: string } | undefined} request The request that it waits for, if the store has it.
 * @param {string} [id] The id to name when the store does not have the request.
 * @returns {string} The note, for example `Waits for "the login page fails" (R1) to finish.`
 */
export function waitNote(request, id = request?.id) {
  const name = request?.triage?.name || nameOf(request?.text);
  return name === "" ? `Waits for ${id} to finish.` : `Waits for "${name}" (${id}) to finish.`;
}

export function finish(store, { session, request, summary, outcome, waitsFor }) {
  const state = fold(store);
  const r = requestOrThrow(state, request);
  if (r.claimedBy !== session) throw new ThreadError("not-holder", `session ${session} does not hold ${request}`);
  if (outcome === "deferred") {
    if (!OPEN_FOR_WORK.has(state.requests[waitsFor]?.state) || waitsFor === request) throw new ThreadError("bad-defer", `${request} can wait only for another open request, not ${waitsFor}`);
    record(store, { type: "released", request, session, why: "deferred", waitsFor });
    return { request, deferred: true, waitsFor };
  }
  record(store, { type: "done", request, summary: cut(summary) });
  record(store, { type: "released", request, session, why: "done" });
  return { request };
}

/**
 * Expires each request that waits for approval for more than 24 hours.
 *
 * @param store - The store from `openStore`.
 * @param now - The time to measure from: a `Date`, an ISO string or milliseconds.
 * @returns `{ expired }`, a list of `{ request, channel, thread }` for the thread notice.
 */
export function expire(store, now) {
  const at = new Date(now).getTime();
  const late = Object.values(fold(store).requests).filter((r) => WAITING.has(r.state) && at - Date.parse(r.postedAt) > EXPIRY_MS);
  for (const r of late) record(store, { type: "expired", request: r.id });
  return { expired: late.map((r) => ({ request: r.id, channel: r.channel, thread: r.thread })) };
}

/**
 * Looks up the DM thread of an away period, or stores it when `channel` and `thread` are given.
 *
 * @param store - The store from `openStore`.
 * @param period - `since` (the away start, an ISO string); `channel` and `thread` of the posted DM message.
 * @returns `{ since, channel, thread, created }`, or null when the period has no thread and none is given.
 */
export function periodThread(store, { since, channel, thread }) {
  const known = fold(store).periods[since];
  if (known) return { ...known, created: false };
  if (!channel || !thread) return null;
  record(store, { type: "period", since, channel, thread });
  return { since, channel, thread, created: true };
}

/**
 * Starts the service after a restart: each working request goes back to `triaged-wait`, so an approver must
 * approve it again.
 *
 * @param store - The store from `openStore`.
 * @returns `{ reverted }`, a list of `{ request, channel, thread }` for the thread notice.
 */
export function recover(store) {
  const working = Object.values(fold(store).requests).filter((r) => r.state === "working");
  for (const r of working) {
    record(store, { type: "released", request: r.id, session: r.claimedBy, why: "dead" });
    record(store, { type: "triaged", request: r.id, ...r.triage, verdict: "ask" });
  }
  return { reverted: working.map((r) => ({ request: r.id, channel: r.channel, thread: r.thread })) };
}

const clip = (text, n = 60) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

function listLines(state) {
  const requests = Object.values(state.requests).map((r) => ({ ...r, line: `${r.id}  ${r.state.padEnd(12)} ${r.repo}  ${clip(r.text)}` }));
  const escalations = Object.values(state.escalations).map((e) => ({ ...e, line: `${e.id}  ${e.status.padEnd(12)} ${e.session}  ${e.tool}: ${clip(e.reason)}` }));
  return [...requests, ...escalations];
}

const COMMANDS = {
  list(state, pos, opt) {
    const items = listLines(state);
    return opt.json ? JSON.stringify(items.map(({ line, ...item }) => item), null, 2) : items.map((i) => i.line).join("\n");
  },
  show(state, [id]) {
    if (!id) throw new UsageError("usage: threads.mjs show <id>");
    const item = state.requests[id] ?? state.escalations[id];
    if (!item) throw new UsageError(`no request or escalation ${id} in the store`);
    const replies = state.replies.filter((r) => r.id === id);
    return JSON.stringify({ ...item, replies }, null, 2);
  },
  sessions(state, pos, opt) {
    const all = Object.values(state.sessions);
    return opt.json ? JSON.stringify(all, null, 2) : all.map((s) => `${s.session}  ${s.status.padEnd(12)} ${s.repo}  pid ${s.pid}`).join("\n");
  },
};

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (a === "--json") opt.json = true;
    else opt[a.slice(2)] = argv[++i];
  }
  return { pos, opt };
}

/**
 * Runs a CLI command and returns its output text.
 *
 * @param argv - The arguments after the script name.
 * @param env - The process environment, for `SHARK_SLACK_HOME`.
 * @throws {UsageError} The command is unknown, or the ID is not in the store.
 */
export function main(argv, env = process.env) {
  const [command, ...rest] = argv;
  const fn = COMMANDS[command];
  if (fn === undefined) throw new UsageError("usage: threads.mjs list|show <id>|sessions [--json] [--store <path>]");
  const { pos, opt } = parseArgs(rest);
  const store = openStore(opt.store ?? join(slackHome(env), "threads.jsonl"));
  return fn(fold(store), pos, opt);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const out = main(process.argv.slice(2));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`threads: ${error.message}\n`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
