#!/usr/bin/env node
/**
 * shark code-health review hook: one review when the agent ends its work, like a code review.
 *
 * Stop (the main session) and SubagentStop (shark:code-writer and shark:lead-engineer only): it runs `analyze:file`
 * on each source file that changed since the session started, and compares each file with its version at that
 * commit. When there are new findings that the agent was not told yet, it blocks the stop and gives the digest as
 * the reason: the agent fixes each finding or accepts it on purpose (`health.mjs baseline allow`), then stops
 * again. A finding is told one time for each session, and a session gets at most MAX_BLOCKS blocks, so the review
 * cannot loop. A later review checks only the files that changed since their last review; when none changed, it
 * only runs `git` (milliseconds).
 *
 * `node health-review.mjs start` (SessionStart) also records the plugin root in the plugin data folder (toolenv.mjs),
 * and records the commit of each repository at the session start: the
 * base of the review, so changes that the agent commits are reviewed too. Without that record, the base is the commit
 * at the first review. `node health-review.mjs base` prints that base for `{ session_id, cwd }` on stdin.
 *
 * It runs only in a project that opted in to code-health (an `analyze:*` or `arch:check` row with a command in
 * `## Commands`); `hook.review: off` (AGENTS.md › Quality budgets) turns it off. In a multi-repo workspace, it
 * reviews the session folder and each repository in the `## Repositories` table, each with its own project file.
 * It fails open: when an analyzer is missing, crashes or runs out of time, it blocks one time with "not verified",
 * then lets the agent stop.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { recordDataDir } from "../skills/code-health/scripts/toolenv.mjs";

const HEALTH = fileURLToPath(new URL("../skills/code-health/scripts/health.mjs", import.meta.url));
const AGENTS = /(^|:)(code-writer|lead-engineer)$/;

/** The time for all analyzer runs of one review: 10 s less than the timeout of the hook entries in hooks.json. */
export const BUDGET_MS = 170000;
/** The most stops that the review blocks in one session. */
export const MAX_BLOCKS = 3;

let healthMod = null;
async function health() {
  healthMod ??= await import(HEALTH);
  return healthMod;
}

function stateDir() {
  const dir = join(process.env.SHARK_HEALTH_STATE_DIR || tmpdir(), "shark-health-review");
  mkdirSync(dir, { recursive: true });
  return dir;
}

const safe = (s) => String(s || "nosession").replace(/[^\w.-]/g, "_");
const stateFile = (sessionId) => join(stateDir(), `${safe(sessionId)}.json`);

function loadState(sessionId) {
  try {
    return JSON.parse(readFileSync(stateFile(sessionId), "utf8"));
  } catch {
    return {};
  }
}

function saveState(sessionId, state) {
  writeFileSync(stateFile(sessionId), JSON.stringify(state));
}

/**
 * Claims one finding for the session: true only for the first caller. Two reviews can overlap (a subagent and the main
 * session), so the claim is a file made with the exclusive flag.
 */
function claim(sessionId, fp) {
  const dir = join(stateDir(), `${safe(sessionId)}.told`);
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, safe(fp)), "", { flag: "wx" });
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    throw e;
  }
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}

/** The repository roots in the `## Repositories` table of a workspace project file (the Path column). */
export function workspaceRepos(project) {
  const m = /^## Repositories\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(project.text || "");
  if (!m) return [];
  const roots = [];
  for (const line of m[1].split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    const path = /^`([^`]+)`$/.exec(cells[2] ?? "")?.[1];
    if (path && !path.startsWith("<")) roots.push(resolve(project.root, path));
  }
  return roots;
}

/** The session folder and the workspace repositories, each loaded once. */
async function projects(cwd) {
  const h = await health();
  const session = h.loadProject(cwd);
  const out = [];
  const seen = new Set();
  for (const root of [session.root, ...workspaceRepos(session)]) {
    if (!existsSync(root)) continue;
    const project = root === session.root ? session : h.loadProject(root);
    const key = realpathSync(project.root);
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ project, key });
    }
  }
  return { session, all: out };
}

/** The source files that changed against `base` (committed, staged, not staged, untracked): most changed lines first. */
export function changed(root, base, isSource) {
  const lines = new Map();
  for (const row of git(root, ["diff", "--numstat", "--no-renames", base]).split("\n")) {
    const [add, del, p] = row.split("\t");
    if (p) lines.set(p, (Number(add) || 0) + (Number(del) || 0));
  }
  for (const p of git(root, ["ls-files", "--others", "--exclude-standard"]).split("\n")) {
    if (!p.trim()) continue;
    try {
      lines.set(p, readFileSync(join(root, p), "utf8").split("\n").length);
    } catch {
      /* unreadable */
    }
  }
  return [...lines]
    .filter(([p]) => isSource(p) && existsSync(join(root, p)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([p]) => p);
}

/** A short text that changes when the file changes: a file with the same text as at its last review is skipped. */
function signature(root, p) {
  try {
    const s = statSync(join(root, p));
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "gone";
  }
}

/** Appends one line to `.git/shark-health/events.log`: what the hook told the agent (never in a diff). */
function logEvent(project, entry) {
  if (!project.gitDir) return;
  try {
    const dir = join(project.gitDir, "shark-health");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "events.log"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    /* best effort */
  }
}

/**
 * The review base of a session for the repository that holds `cwd`: the commit recorded at the session start, or null
 * when none was recorded. Other tools (the shark-overdrive pane) read it to review the same range as the stop.
 */
export function reviewBase(sessionId, cwd) {
  const bases = loadState(sessionId).bases ?? {};
  let here;
  try {
    here = realpathSync(cwd);
  } catch {
    return null;
  }
  const inside = Object.keys(bases).filter((root) => here === root || here.startsWith(`${root}/`));
  const root = inside.sort((a, b) => b.length - a.length)[0];
  return root === undefined ? null : bases[root];
}

/** SessionStart: records the commit of each repository at the session start (the base of the review). */
export async function start(input) {
  const { all } = await projects(input.cwd || process.cwd());
  const state = loadState(input.session_id);
  state.bases ??= {};
  for (const { project, key } of all) {
    if (project.gitDir) state.bases[key] ??= git(project.root, ["rev-parse", "HEAD"]).trim() || "HEAD";
  }
  saveState(input.session_id, state);
}

/** The projects that opted in to code-health and did not turn the review off. */
function activeProjects(h, all) {
  const reviewOn = ({ project }) => String(project.budgets["hook.review"] ?? "on").toLowerCase() !== "off";
  return all.filter((p) => h.projectOptedIn(p.project) && reviewOn(p));
}

/** The files of each project that changed since their last review. Sets the base of a project that has none. */
function pendingWork(h, active, state) {
  const isSource = (p) => h.SOURCE_EXT.test(p);
  const work = [];
  for (const { project, key } of active) {
    state.bases[key] ??= git(project.root, ["rev-parse", "HEAD"]).trim() || "HEAD";
    // Only the files that changed since their last review: a reviewed finding is claimed, so a file that did not
    // change has nothing new to tell.
    const seen = (state.reviewed[key] ??= {});
    const files = h.withoutGenerated(project.root, changed(project.root, state.bases[key], isSource)).filter((p) => seen[p] !== signature(project.root, p));
    if (files.length) work.push({ project, key, files, base: state.bases[key] });
  }
  return work;
}

/** Reviews one file. Returns the digest text, the count of findings told before, the files not verified, and the signature to record. */
function reviewFile(h, w, rel, { session, sid, left }) {
  const sig = signature(w.project.root, rel);
  const r = h.cmdFile(w.project, rel, { base: w.base, timeoutMs: left });
  // In a workspace, a path names its repository folder, so the agent knows where the file is.
  const scope = w.project === session ? rel : join(relative(session.root, w.project.root), rel).split("\\").join("/");
  const out = { text: null, retold: 0, notVerified: [], sig: null };
  if (r.code === h.EXIT.NEW && r.findings?.length) {
    const fresh = r.findings.filter((f) => claim(sid, f.fp));
    out.retold = r.findings.length - fresh.length;
    if (fresh.length) out.text = h.digest(fresh, { scope, budgets: w.project.budgets, notVerified: r.notVerified ?? [] });
  }
  const done = r.code === h.EXIT.CLEAN || r.code === h.EXIT.NEW;
  if (done && !r.notVerified?.length) out.sig = sig;
  else out.notVerified = r.notVerified ?? [];
  return out;
}

/** Reviews the files of one project into `acc`, until the deadline. */
function reviewFiles(h, w, ctx, acc) {
  for (const rel of w.files) {
    const left = ctx.deadline - Date.now();
    if (left < 1000) {
      acc.notVerified.push(`${w.files.slice(w.files.indexOf(rel)).length} file(s) from ${rel}: no time left`);
      return;
    }
    const r = reviewFile(h, w, rel, { session: ctx.session, sid: ctx.sid, left });
    acc.retold += r.retold;
    if (r.text) acc.texts.push(r.text);
    if (r.sig) ctx.state.reviewed[w.key][rel] = r.sig;
    acc.notVerified.push(...r.notVerified);
  }
}

/** The reason that Claude gets, and the kind of the review, from what the review found. */
function verdict({ texts, notVerified, retold }, state) {
  if (texts.length) {
    const reason =
      "code-health review of the changes in this session (shark:code-health §1):\n\n" +
      texts.join("\n\n") +
      "\n\nFix each finding, or accept it on purpose with `node <shark>/skills/code-health/scripts/health.mjs " +
      'baseline allow <id> --reason "<why>"`. Then finish, and name each accepted finding in your report.';
    return { reason, kind: "digest" };
  }
  if (notVerified.length && !state.warned) {
    state.warned = true;
    const reason = `code-health: not verified (${notVerified.join("; ")}). Say "code-health: not verified" in your report, then finish.`;
    return { reason, kind: "not-verified" };
  }
  return { reason: null, kind: notVerified.length ? "not-verified" : retold ? "told" : "clean" };
}

/** The state of the session, with the review records present. */
function loadReviewState(sid) {
  const state = loadState(sid);
  state.bases ??= {};
  state.reviewed ??= {};
  return state;
}

/** Reviews all pending work, one project after the other. Returns what the review found. */
function runWork(h, work, ctx, base) {
  const acc = { texts: [], notVerified: [], retold: 0 };
  for (const w of work) {
    logEvent(w.project, { ...base, files: w.files, kind: "start" });
    reviewFiles(h, w, ctx, acc);
  }
  return acc;
}

/** Logs the end of a review in each project that was reviewed. */
function logVerdict(work, base, { kind, reason, retold, ms }) {
  const extra = { ...(retold ? { retold } : {}), ...(reason ? { text: reason } : {}) };
  for (const w of work) logEvent(w.project, { ...base, files: w.files, ms, kind, ...extra });
}

/** The fields that each log line of a review has. */
function eventBase(input) {
  return { session: input.session_id ?? null, event: input.hook_event_name || "Stop", agent: input.agent_type ?? "main" };
}

/** Logs that the cap of blocks stopped the review. Returns null: the agent may stop. */
function logCapped(work, base) {
  for (const w of work) logEvent(w.project, { ...base, files: w.files, kind: "capped" });
  return null;
}

/** The event, the session folder and the projects to review, or null when this stop is not reviewed. */
async function selectProjects(h, input, event) {
  if (event === "SubagentStop" && !AGENTS.test(input.agent_type ?? "")) return null;
  const { session, all } = await projects(input.cwd || process.cwd());
  const active = activeProjects(h, all);
  return active.length ? { session, active } : null;
}

/** Decides the review. Returns { block } (the reason that Claude gets), or null to let the agent stop. */
export async function review(input, { budgetMs = BUDGET_MS } = {}) {
  const base = eventBase(input);
  const h = await health();
  const selected = await selectProjects(h, input, base.event);
  if (!selected) return null;

  const sid = input.session_id;
  const state = loadReviewState(sid);
  const work = pendingWork(h, selected.active, state);
  saveState(sid, state);
  if (!work.length) return null;
  if ((state.blocks ?? 0) >= MAX_BLOCKS) return logCapped(work, base);

  const t0 = Date.now();
  const acc = runWork(h, work, { session: selected.session, sid, state, deadline: t0 + budgetMs }, base);
  const { reason, kind } = verdict(acc, state);
  if (reason) state.blocks = (state.blocks ?? 0) + 1;
  saveState(sid, state);
  logVerdict(work, base, { kind, reason, retold: acc.retold, ms: Date.now() - t0 });
  return reason ? { block: reason } : null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", async () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    try {
      if (process.argv.includes("base")) {
        // `base`: prints the session's review base for `cwd`, or nothing (reviewBase).
        process.stdout.write(reviewBase(input.session_id, input.cwd || process.cwd()) ?? "");
      } else if (process.argv.includes("start")) {
        // Before the review base, so that a missing project file cannot skip it.
        recordDataDir();
        await start(input);
      }
      else {
        const r = await review(input);
        if (r?.block) process.stdout.write(JSON.stringify({ decision: "block", reason: r.block }));
      }
    } catch (e) {
      if (process.env.SHARK_HEALTH_DEBUG) process.stderr.write(`shark code-health review: ${e.stack}\n`);
    }
    process.exit(0);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
