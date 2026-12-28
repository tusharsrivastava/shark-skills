#!/usr/bin/env node
// Away mode: while the owner is away, no tool call waits on a permission prompt. This script owns the away state,
// the hard-deny rules and the away log. The away-guard hook and the shark-overdrive mod call it; nobody else writes
// these files. Away mode is for one session: state `.shark/local/away/<session>.json`, log
// `.shark/local/away/<session>.log.jsonl` (append-only, gitignored). Another session of the same repository is not away.
//
//   away.mjs on [--until <ISO time>]   turn away mode on; print {"on":true,"since","until"?,"backup","notice"}: the remote
//                                      of the backup push or null, and one text about it for the user
//   away.mjs off [--json]              turn it off; print the Markdown digest of the period, or with --json
//                                      {"since"?,"endedAt","counts","queued","escalated","digest"}
//   away.mjs status [--json]           print {"on","since"?,"until"?,"counts":{allow,deny,reconsider,escalate,hard-deny,queued}}
//   away.mjs check --json              stdin {"tool","input"}; print {"hard":true,"reason"} or {"hard":false}
//   away.mjs log                       stdin: one log entry (JSON); append it to the log
//   away.mjs context --json            print {"ownerRules","invariants","places"} for the judge
//
// `on`, `off`, `status` and `log` act on one session: `--session <id>`, else the env `CLAUDE_CODE_SESSION_ID`.
// The files live in the main working tree: every linked worktree of the repository reads and writes the same state.
// The project root is `CLAUDE_PROJECT_DIR` when it is set, else the folder of the call.
// A state with `until` in the past, a missing state file or an unreadable one reads as off: the guard never blocks
// a call because of its own fault. Every reason text starts with `Away mode is on: `.
//
// Exit codes: 0 done; 2 usage error or a bad log entry.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { findRoot, findWorkspace, hasPlaceholder, keyValueRows, localFileOf, projectSection, projectText, repositories, unquote } from "../../code-health/scripts/project.mjs";
import { isMain } from "../../code-health/scripts/main.mjs";
import { commandsOf, lineOf, writesOf } from "./away-commands.mjs";

export const AWAY_DIR = ".shark/local/away";
export const PREFIX = "Away mode is on: ";
const VERDICTS = ["allow", "deny", "reconsider", "escalate", "hard-deny"];
const MAKERS = ["rule", "judge", "fallback", "owner"];
const INPUT_LIMIT = 2000;

class UsageError extends Error {}

export const REASONS = {
  push: `${PREFIX}push and publish wait for the owner; queued.`,
  force: `${PREFIX}force push waits for the owner; queued.`,
  settings: `${PREFIX}permission settings change only with the owner; queued.`,
  ask: `${PREFIX}the owner cannot answer. Take your recommended option, record it as taken by default (decisions.mjs ask --default), and continue.`,
  plan: `${PREFIX}nobody can approve the plan. Write it to a file, then continue with work that needs no approval.`,
  fallback: `${PREFIX}no judge is loaded, so this call waits for the owner; queued. Continue with other work.`,
};

const PREFIX_WORDS = /^(?:\w+=\S*\s+|sudo\s+)*/;
const GIT_OPTIONS = String.raw`(?:-\S+\s+(?:[^\s-]\S*\s+)?)*`;
const PACKAGE_OPTIONS = String.raw`(?:-\S+\s+(?:(?!run\s)[^\s-]\S*\s+)?)*`;
const PUSH_FAMILY = new RegExp(
  `^(?:${[
    `git\\s+${GIT_OPTIONS}push`,
    String.raw`gh\s+pr\s+merge`,
    String.raw`gh\s+release\s+create`,
    String.raw`gh\s+api\s(?=.*\s?(?:-X|--method)[\s=]*["']?put\b).*\bpulls/[^/\s]+/merge`,
    `p?npm\\s+${PACKAGE_OPTIONS}publish`,
    `yarn\\s+(?:workspace\\s+\\S+\\s+|workspaces\\s+foreach\\s+)?${PACKAGE_OPTIONS}(?:npm\\s+)?publish`,
    `cargo\\s+(?:\\+\\S+\\s+)?${PACKAGE_OPTIONS}publish`,
  ].join("|")})(?![\\w-])`,
  "i",
);
const FORCE_PUSH = /\s(?:-f|--force(?:-with-lease)?(?:=\S*)?|\+\S+)(?=\s|$)/;
const REMOTE_NAME = /^\w[\w.-]*$/;
const TEMP_BRANCH = /^temp\/D-\d{8}-[0-9a-f]{4}$/;
const REDIRECTS = /(?:\s+\d*>\S*)+\s*$/;
const FILE_TOOLS = { Edit: "file_path", MultiEdit: "file_path", Write: "file_path", NotebookEdit: "notebook_path" };
const SETTINGS_FILES = ["settings.json", "settings.local.json"];

const SESSION_ID = /^[A-Za-z0-9][\w.-]{0,127}$/;
const stateFile = (root, session) => join(root, AWAY_DIR, `${session}.json`);
const logFile = (root, session) => join(root, AWAY_DIR, `${session}.log.jsonl`);

/**
 * Picks the session id of a call.
 *
 * @param flagValue - The value of `--session`, or undefined.
 * @param env - The environment. `CLAUDE_CODE_SESSION_ID` is the fallback.
 * @returns The id, or undefined when none is given or the id is not a safe file name.
 */
export function sessionOf(flagValue, env = process.env) {
  const id = flagValue || env.CLAUDE_CODE_SESSION_ID || "";
  return SESSION_ID.test(id) ? id : undefined;
}

const needSession = (session) => {
  if (!session) throw new UsageError("no session id: pass --session or run inside a Claude Code session");
  return session;
};

/**
 * Finds the folder that holds the away files: the main working tree of the repository.
 *
 * @param dir - Any folder in the repository or in one of its linked worktrees.
 * @param env - The environment. `CLAUDE_PROJECT_DIR`, when set, replaces `dir`.
 * @returns The main working tree. Outside git, or for a bare repository, the nearest folder with `.git`, else the start folder.
 */
export function rootOf(dir, env = process.env) {
  const root = findRoot(env.CLAUDE_PROJECT_DIR || dir);
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return basename(common) === ".git" ? dirname(common) : root;
  } catch {
    return root;
  }
}

/**
 * Reads the away state of one session.
 *
 * @param root - The project root.
 * @param session - The session id.
 * @param now - The time to compare with `until`, in milliseconds.
 * @returns `{ on, since?, until? }`. A missing, expired or unreadable state gives `on: false`.
 */
export function readState(root, session, now = Date.now()) {
  let text;
  try {
    text = readFileSync(stateFile(root, session), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { on: false };
    process.stderr.write(`shark away.state_unreadable: ${stateFile(root, session)}: ${e.message}\n`);
    return { on: false };
  }
  try {
    const state = JSON.parse(text);
    if (state === null || typeof state !== "object") throw new Error("not an object");
    const expired = state.until !== undefined && Date.parse(state.until) <= now;
    return state.on === true && !expired ? state : { ...state, on: false };
  } catch (e) {
    process.stderr.write(`shark away.state_unreadable: ${stateFile(root, session)}: ${e.message}\n`);
    return { on: false };
  }
}

function writeState(root, session, state) {
  mkdirSync(dirname(stateFile(root, session)), { recursive: true });
  writeFileSync(stateFile(root, session), `${JSON.stringify(state)}\n`);
}

/** Turns away mode on for one session. A second call keeps the period and changes `until`. */
export function turnOn(root, session, until, now = new Date()) {
  const current = readState(root, session, now.getTime());
  const state = { on: true, since: current.on ? current.since : now.toISOString() };
  if (until !== undefined) {
    const time = Date.parse(until);
    if (Number.isNaN(time)) throw new UsageError(`--until needs an ISO time, got "${until}"`);
    state.until = new Date(time).toISOString();
  }
  writeState(root, session, state);
  return state;
}

/** One value of `## Away mode`; "" for a missing row, `none` or a placeholder. A row of the local file wins. */
function awayValue(root, key) {
  let rows = {};
  try {
    rows = { ...keyValueRows(projectText(root), "Away mode"), ...keyValueRows(localFileOf(root)?.text ?? "", "Away mode") };
  } catch (e) {
    process.stderr.write(`shark away.rows_unreadable: ${root}: ${e.message}\n`);
  }
  const value = rows[key] ?? "";
  return /^none$/i.test(value) || hasPlaceholder(value) ? "" : value;
}

/**
 * The command patterns of the owner's exceptions: the `allow` row of `## Away mode`. A row of the local file wins.
 *
 * @param root - The project root.
 * @returns The patterns, in order. A missing section, a `none` value or a placeholder gives an empty list.
 */
export function readAllow(root) {
  return awayValue(root, "allow").split(";").map((p) => unquote(p.trim())).filter(Boolean);
}

/**
 * The remote that gets the backup push of a `temp/<decision id>` branch: the `backup` row of `## Away mode`.
 *
 * @param root - The project root.
 * @returns The remote name, or null when the row is missing, `none`, a placeholder or no remote name.
 */
export function readBackup(root) {
  const value = awayValue(root, "backup");
  return REMOTE_NAME.test(value) ? value : null;
}

const backupNotice = (remote) =>
  remote
    ? `Backup push is on: work on a spec that you did not approve goes to a temp/<decision id> branch on ${remote}. You approve or reject it when you are back.`
    : "Backup push is off: work on a spec that you did not approve stays in local commits on a temp/<decision id> branch, so a disk failure loses it. To turn the push on, write a git remote in the `backup` row of `## Away mode` in AGENTS.md. On a public repository, everyone can read the pushed work.";

const matchesPattern = (words, pattern) => {
  const wanted = pattern.split(/\s+/);
  return words.length >= wanted.length && wanted.every((w, i) => w === "*" || w === words[i]);
};

/** Tells if a command pushes one temp branch to the backup remote under its own name, and nothing else. */
function isBackupPush(command, remote) {
  const [git, push, ...args] = command.replace(REDIRECTS, "").split(/\s+/);
  const [target, branch, ...rest] = /^(?:-u|--set-upstream)$/.test(args[0]) ? args.slice(1) : args;
  return git === "git" && push === "push" && target === remote && TEMP_BRANCH.test(branch) && rest.length === 0;
}

/** The decision of the hard-deny rules for one call: `{ hard: true, reason }` or `{ hard: false }`. */
export function checkCall({ tool, input }, options = {}) {
  const rules = { home: homedir(), allow: [], backup: null, ...options };
  if (tool === "AskUserQuestion") return { hard: true, reason: REASONS.ask };
  if (tool === "ExitPlanMode") return { hard: true, reason: REASONS.plan };
  if (tool === "Bash") return checkCommand(String(input?.command ?? ""), rules);
  const path = input?.[FILE_TOOLS[tool]];
  if (typeof path === "string" && isSettingsFile(path, rules.home)) return { hard: true, reason: REASONS.settings };
  return { hard: false };
}

function checkCommand(command, { home, allow, backup }) {
  const cwd = process.cwd();
  const typed = command.split(/[;&|\n]+/).map((part) => part.replace(/^[\s(]+/, "").replace(PREFIX_WORDS, ""));
  const parts = [...typed, ...commandsOf(command, cwd).map(({ words }) => lineOf(words))];
  const pushes = parts.filter((part) => PUSH_FAMILY.test(part));
  if (pushes.some((part) => /^git\b/.test(part) && FORCE_PUSH.test(part))) return { hard: true, reason: REASONS.force };
  const isAllowed = (part) => (backup !== null && isBackupPush(part, backup)) || allow.some((pattern) => matchesPattern(part.split(/\s+/), pattern));
  const open = pushes.filter((part) => !isAllowed(part));
  if (open.length) return { hard: true, reason: REASONS.push };
  return writesOf(command, cwd).some((path) => isSettingsFile(path, home)) ? { hard: true, reason: REASONS.settings } : { hard: false };
}

function isSettingsFile(path, home) {
  const full = resolve(path.startsWith("~/") ? join(home, path.slice(2)) : path);
  return SETTINGS_FILES.includes(basename(full)) && basename(dirname(full)) === ".claude";
}

const cut = (value) => (typeof value === "string" ? value : JSON.stringify(value ?? "")).slice(0, INPUT_LIMIT);

const ENTRY_RULES = [
  [(e) => e !== null && typeof e === "object", () => "a log entry is a JSON object"],
  [(e) => typeof e.tool === "string" && e.tool !== "", () => "a log entry needs a tool"],
  [(e) => VERDICTS.includes(e.verdict), () => `verdict must be one of ${VERDICTS.join(", ")}`],
  [(e) => MAKERS.includes(e.by), () => `by must be one of ${MAKERS.join(", ")}`],
  [(e) => typeof e.reason === "string" && e.reason.startsWith(PREFIX), () => `reason must start with "${PREFIX}"`],
];

/** Throws a UsageError for the first rule that a log entry breaks. */
function checkEntry(entry) {
  for (const [holds, message] of ENTRY_RULES) if (!holds(entry)) throw new UsageError(message());
}

/**
 * Appends one entry to the away log of a session.
 *
 * @param root - The project root.
 * @param session - The session id.
 * @param entry - `{ tool, input, verdict, reason, by, queued?, agentId?, at?, period? }`.
 * @returns The entry as written.
 * @throws UsageError The entry has no tool, an unknown verdict or maker, or a reason without the away prefix.
 */
export function record(root, session, entry, now = new Date()) {
  checkEntry(entry);
  const line = {
    at: entry.at ?? now.toISOString(),
    period: entry.period ?? readState(root, session, now.getTime()).since ?? "",
    ...(entry.agentId ? { agentId: entry.agentId } : {}),
    tool: entry.tool,
    input: cut(entry.input),
    verdict: entry.verdict,
    queued: entry.queued === true,
    reason: entry.reason,
    by: entry.by,
  };
  mkdirSync(dirname(logFile(root, session)), { recursive: true });
  appendFileSync(logFile(root, session), `${JSON.stringify(line)}\n`);
  return line;
}

/** The log entries of one period of one session, oldest first. A line that is not JSON is skipped. */
export function entriesOf(root, session, since) {
  let text = "";
  try {
    text = readFileSync(logFile(root, session), "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return text.split("\n").flatMap((l) => {
    try {
      const line = l ? JSON.parse(l) : null;
      return line && line.period === since ? [line] : [];
    } catch {
      return [];
    }
  });
}

function countsOf(entries) {
  const counts = { allow: 0, deny: 0, reconsider: 0, escalate: 0, "hard-deny": 0, queued: 0 };
  for (const e of entries) {
    if (e.verdict in counts) counts[e.verdict] += 1;
    if (e.queued) counts.queued += 1;
  }
  return counts;
}

/** The status of away mode for one session: the state fields and the counts of the current period. */
export function statusOf(root, session, now = Date.now()) {
  const { on, since, until } = readState(root, session, now);
  return { on, ...(since ? { since } : {}), ...(until ? { until } : {}), counts: countsOf(since ? entriesOf(root, session, since) : []) };
}

function digestOf(since, entries) {
  const counts = countsOf(entries);
  const queued = entries.filter((e) => e.queued);
  const escalated = entries.filter((e) => e.verdict === "escalate");
  const listing = (rows) => (rows.length ? rows.map((e) => `- ${e.at} \`${e.tool}\` \`${e.input.slice(0, 200).replaceAll("`", "'")}\`: ${e.reason}`) : ["None."]);
  return [
    `# Away mode: ${since || "no period"}`,
    "",
    ...Object.entries(counts).map(([name, n]) => `- ${name}: ${n}`),
    "",
    "## Queued calls",
    "",
    ...listing(queued),
    "",
    "## Escalated calls",
    "",
    ...listing(escalated),
    "",
  ].join("\n");
}

/** Turns away mode off for one session and returns the Markdown digest of the period. */
export function turnOff(root, session, now = new Date()) {
  return turnOffReport(root, session, now).digest;
}

/**
 * Turns away mode off and gives the report of the period.
 *
 * @returns `{ since?, endedAt, counts, queued, escalated, digest }`: each call is `{ at, tool, input, reason }`; `digest` is the Markdown that `off` prints.
 */
export function turnOffReport(root, session, now = new Date()) {
  const { since } = readState(root, session, now.getTime());
  const entries = since ? entriesOf(root, session, since) : [];
  const endedAt = now.toISOString();
  writeState(root, session, { on: false, ...(since ? { since } : {}), endedAt });
  const call = (e) => ({ at: e.at, tool: e.tool, input: e.input, reason: e.reason });
  return {
    ...(since ? { since } : {}),
    endedAt,
    counts: countsOf(entries),
    queued: entries.filter((e) => e.queued).map(call),
    escalated: entries.filter((e) => e.verdict === "escalate").map(call),
    digest: digestOf(since, entries),
  };
}

function gitWorktrees(root) {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
  } catch {
    return [];
  }
}

const backupPatterns = (root) => [readBackup(root)].filter(Boolean).map((remote) => `git push ${remote} temp/<decision id>`);

/** What the judge reads: the owner rules and invariants text of the project, and the folders that count as places. */
export function contextOf(root, env = process.env) {
  const section = (name) => projectSection(root, name)?.text.trim() ?? "";
  const workspace = findWorkspace(root);
  const members = workspace ? repositories(projectText(workspace), workspace).map((r) => r.path) : [];
  const places = [root, ...gitWorktrees(root), ...members, ...(env.CLAUDE_SCRATCHPAD ? [env.CLAUDE_SCRATCHPAD] : []), tmpdir()];
  return { ownerRules: section("Owner rules"), invariants: section("Invariants"), allow: [...readAllow(root), ...backupPatterns(root)], places: [...new Set(places.filter(isAbsolute))] };
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function parseStdin(what) {
  try {
    return JSON.parse(readStdin());
  } catch {
    throw new UsageError(`${what} needs one JSON object on stdin`);
  }
}

/** Runs one command; returns the text to print. */
export function run(args, root, env = process.env) {
  const [command, ...rest] = args;
  const session = () => needSession(sessionOf(flag(rest, "--session"), env));
  const json = (value) => `${JSON.stringify(value)}\n`;
  switch (command) {
    case "on":
      return json({ ...turnOn(root, session(), flag(rest, "--until")), backup: readBackup(root), notice: backupNotice(readBackup(root)) });
    case "off":
      return rest.includes("--json") ? json(turnOffReport(root, session())) : turnOff(root, session());
    case "status": {
      const status = statusOf(root, session());
      return rest.includes("--json") ? json(status) : `${Object.entries(status.counts).map(([k, n]) => `${k}: ${n}`).join(", ")}\naway mode is ${status.on ? "on" : "off"}\n`;
    }
    case "check": {
      const call = parseStdin("check");
      return json(checkCall({ tool: call?.tool, input: call?.input }, { allow: readAllow(root), backup: readBackup(root) }));
    }
    case "log":
      record(root, session(), parseStdin("log"));
      return "";
    case "context":
      return json(contextOf(root));
    default:
      throw new UsageError("usage: away.mjs on [--until <ISO time>] | off | status [--json] | check --json | log | context --json (on, off, status, log: [--session <id>])");
  }
}

if (isMain(import.meta.url)) {
  try {
    process.stdout.write(run(process.argv.slice(2), rootOf(process.cwd())));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`away: ${e.message}\n`);
    process.exit(2);
  }
}
