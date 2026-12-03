#!/usr/bin/env node
/**
 * shark code-health stale notice: what is not reviewed, when the agent ends its turn.
 *
 * Stop (the main session) and SubagentStop (shark:code-writer and shark:lead-engineer only): it computes which changed
 * source files were not reviewed since their last edit (`health.mjs review --status`, no analyzer runs) and tells the
 * model, which runs the review now or says "later" (owner decision of 2026-11-30). It never blocks. It is silent when
 * nothing is stale, when it told this state already, when a background task or a scheduled wake-up is pending (the
 * turn ends in the middle of the work), and after MAX_CHAIN notices in one turn. "Later" ends at `git commit`:
 * hooks/stale-checks.mjs refuses it or asks the user there.
 *
 * When the main session ends its turn and gets no notice, it starts a grade in the background for each repository whose
 * last grade is stale (`health.mjs` startGrade, D-20261130-ec07; `hook.grade: off` turns it off), also while a background
 * task or a wake-up is pending (D-20261203-63f2); an agent's end starts none. It does not wait for it.
 *
 * `node health-review.mjs start` (SessionStart) records the plugin root in the plugin data folder (toolenv.mjs), and
 * the commit of each repository at the session start: the base of the review, so changes that the agent commits are
 * reviewed too. Without that record, the base is the commit at the first stop. `node health-review.mjs base` prints
 * that base for `{ session_id, cwd }` on stdin.
 *
 * It runs only in a project that opted in to code-health (an `analyze:file` or `analyze:diff` row with a command in
 * `## Commands`); `hook.review: off` (AGENTS.md › Quality budgets) turns it off. In a multi-repo workspace, it checks
 * the session folder and each repository in the `## Repositories` table, each with its own project file.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repositories } from "../skills/code-health/scripts/project.mjs";
import { recordDataDir } from "../skills/code-health/scripts/toolenv.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const HEALTH = fileURLToPath(new URL("../skills/code-health/scripts/health.mjs", import.meta.url));
const AGENTS = /(^|:)(code-writer|lead-engineer)$/;
const SHOWN = 5; // file names in one notice

/** The most notices in one turn: each one continues the turn, so a model that edits after each cannot loop. */
export const MAX_CHAIN = 3;

let healthMod = null;
async function health() {
  healthMod ??= await import(HEALTH);
  return healthMod;
}

function stateFile(sessionId) {
  const dir = join(process.env.SHARK_HEALTH_STATE_DIR || tmpdir(), "shark-health-review");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${String(sessionId || "nosession").replace(/[^\w.-]/g, "_")}.json`);
}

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

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}

/** The repository roots in the `## Repositories` table of a workspace project file. */
export const workspaceRepos = (project) => repositories(project.text, project.root).map((repo) => repo.path);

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

/** Whether a project is reviewed: it has a review row, and `hook.review` is not off. */
export const isReviewed = (h, project) => h.hasReviewRow(project) && String(project.budgets["hook.review"] ?? "on").toLowerCase() !== "off";

/** "2 files (a, b)": the count and the first names. */
export function fileList(files) {
  const more = files.length > SHOWN ? ` and ${files.length - SHOWN} more` : "";
  return `${files.length} ${files.length === 1 ? "file" : "files"} (${files.slice(0, SHOWN).join(", ")}${more})`;
}

/** The command that reviews a project against a base. */
export const reviewCommand = (root, base) => `cd "${root}" && node "${HEALTH}" review --base ${base}`;

/** A text that changes with each edit of a stale file. */
function fingerprint(root, files) {
  const sum = createHash("sha256");
  for (const f of files) {
    sum.update(`${f}\0`);
    try {
      sum.update(readFileSync(join(root, f)));
    } catch {
      sum.update("gone");
    }
  }
  return sum.digest("hex").slice(0, 24);
}

/** The stale work of each project that this session did not hear about yet. Sets the base of a project without one. */
function staleWork(h, all, state) {
  const work = [];
  for (const { project, key } of all.filter((p) => isReviewed(h, p.project))) {
    state.bases[key] ??= git(project.root, ["rev-parse", "HEAD"]).trim() || "HEAD";
    const { stale, base } = h.reviewAnswer(project, "session", { sessionBase: state.bases[key] });
    const print = fingerprint(project.root, stale);
    if (stale.length && state.told[key] !== print) work.push({ project, key, stale, print, base });
  }
  return work;
}

const isWaiting = (input) => Boolean(input.background_tasks?.length || input.session_crons?.length);

/** Whether this stop can get a notice: the main session, or an agent that writes code, with its work at an end. */
function isAtEnd(input) {
  const isCoder = input.hook_event_name !== "SubagentStop" || AGENTS.test(input.agent_type ?? "");
  return isCoder && !isWaiting(input);
}

/** The fields of each log line of a notice. */
function eventBase(input) {
  return { session: input.session_id ?? null, event: input.hook_event_name || "Stop", agent: input.agent_type ?? "main", kind: "stale" };
}

/** The text that the model gets at this stop, or null. */
export async function notice(input) {
  if (!isAtEnd(input)) return null;
  const h = await health();
  const { all } = await projects(input.cwd || process.cwd());
  const state = { told: {}, bases: {}, chain: 0, ...loadState(input.session_id) };
  if (!input.stop_hook_active) state.chain = 0;
  const work = state.chain < MAX_CHAIN ? staleWork(h, all, state) : [];
  const base = eventBase(input);
  for (const w of work) {
    state.told[w.key] = w.print;
    h.logEvent(w.project, { ...base, files: w.stale });
  }
  if (work.length) state.chain += 1;
  saveState(input.session_id, state);
  return work.length ? noticeText(work) : null;
}

/** Starts a background grade in each repository with a stale one, when the main session ends its turn, also while work is pending (D-20261203-63f2). Logs `grade-start` or `grade-skip` with the reason. */
export async function gradeAtHandOver(input, start) {
  if (input.hook_event_name === "SubagentStop") return;
  const h = await health();
  const waiting = isWaiting(input);
  for (const { project } of (await projects(input.cwd || process.cwd())).all) {
    const { started, reason } = h.startGrade(project, start);
    h.logEvent(project, { session: input.session_id ?? null, event: started ? "grade-start" : "grade-skip", reason, waiting });
  }
}

function noticeText(work) {
  const lines = work.map((w) => `- not reviewed since the last edit: ${fileList(w.stale)}. Run: ${reviewCommand(w.project.root, w.base)}`);
  return (
    `code-health (shark:code-health §1):\n${lines.join("\n")}\n` +
    "If the work is done, run the review now and treat its findings like a failing test. If you are in the middle of " +
    'the work, say "code-health review: later" and go on. A git commit of it is refused, or the user is asked, while it is stale.'
  );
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
        recordDataDir(process.env, undefined, input.session_id);
        await start(input);
      } else {
        const text = await notice(input);
        if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name || "Stop", additionalContext: text } }));
        else await gradeAtHandOver(input);
      }
    } catch (e) {
      if (process.env.SHARK_HEALTH_DEBUG) process.stderr.write(`shark code-health review: ${e.stack}\n`);
    }
    process.exit(0);
  });
}

if (isMain(import.meta.url)) main();
