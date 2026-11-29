#!/usr/bin/env node
/**
 * Finds and checks the PR pointer of a repository: the file that tells shark:review how this user reads and answers
 * pull requests on this repository (by hand, through a command-line tool, or through an MCP connector).
 *
 * Usage:
 *   pr-pointer.mjs resolve [--repo <repository>] [--workspace <workspace folder>]   print the pointer as JSON
 *   pr-pointer.mjs check <pointer.md>                                               check one pointer file
 *
 * The pointer is `.shark/local/pr.md`, a `| Key | Value |` table (references/pr-pointer.md). `.shark/local/` is not in git,
 * so each user has their own. `resolve` reads, in this order, the first file that exists:
 *   1. <repository>/.shark/local/pr.md
 *   2. <workspace>/.shark/local/pr.md, where the workspace is `--workspace`, or the nearest folder above the
 *      repository whose AGENTS.md or CLAUDE.md has `## Repositories`
 *   3. the default: via manual, post never. The review stays a Markdown file.
 * It also reads the host from the `origin` remote, as a hint for the setup.
 *
 * Exit codes: 0 the pointer is valid (resolve prints it); 1 the pointer has problems; 2 a usage error.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { table } from "../../solution-spec/scripts/spec-check.mjs";

export const POINTER = join(".shark", "local", "pr.md");
export const VIA = ["manual", "cli", "mcp"];
export const POST = ["never", "ask", "auto"];
export const APPROVE = ["never", "allow"];
export const REQUIRED = {
  manual: [],
  cli: ["pr:view", "pr:diff", "pr:post"],
  mcp: ["mcp:view", "mcp:diff", "mcp:post"],
};
const WORD_EDGE = "(?<![a-z0-9])";
const WORD_END = "(?![a-z0-9])";
const APPROVES = new RegExp(`${WORD_EDGE}(approve|request[-_ ]changes)${WORD_END}`, "i");
const SHORT_APPROVE_FLAG = /(?:^|\s)-[ar](?=\s|=|$)/;
const LANDS = new RegExp(`${WORD_EDGE}(merge|close|push)${WORD_END}`, "i");
export const PLACEHOLDERS = ["pr", "file", "owner", "repo", "base", "head", "body"];
export const DEFAULT = Object.freeze({
  source: "default",
  host: "unknown",
  via: "manual",
  post: "never",
  approve: "never",
  out: ".shark/local/reviews",
  keys: {},
});

/**
 * Reads a pointer file.
 *
 * @param {string} text The Markdown of the pointer.
 * @returns {{ host: string, via: string, post: string, approve: string, out: string, keys: Record<string,string> }}
 */
export function parsePointer(text) {
  const { rows } = table(text);
  const keys = {};
  for (const r of rows) {
    const key = (r[0] ?? "").replace(/`/g, "").trim();
    const raw = (r[1] ?? "").trim().replaceAll("\\|", "|");
    const value = /^`.*`$/.test(raw) ? raw.slice(1, -1) : raw;
    if (key) keys[key] = value;
  }
  const take = (k, fallback, lower = true) => {
    const v = (keys[k] ?? "").trim();
    delete keys[k];
    return (lower ? v.toLowerCase() : v) || fallback;
  };
  return {
    host: take("host", "unknown"),
    via: take("via", "manual"),
    post: take("post", "never"),
    approve: take("approve", "never"),
    out: take("out", DEFAULT.out, false),
    keys,
  };
}

/**
 * Checks a parsed pointer.
 *
 * @param {ReturnType<typeof parsePointer>} p The pointer.
 * @returns {string[]} The problems.
 */
export function checkPointer(p) {
  return [...checkModes(p), ...Object.entries(p.keys).flatMap(([k, v]) => checkCommand(k, v, p.approve))];
}

/** The values of via, post and approve, and the keys that via needs. */
function checkModes(p) {
  const problems = [];
  if (!VIA.includes(p.via)) problems.push(`via "${p.via}" is not one of: ${VIA.join(", ")}.`);
  if (!POST.includes(p.post)) problems.push(`post "${p.post}" is not one of: ${POST.join(", ")}.`);
  if (!APPROVE.includes(p.approve)) problems.push(`approve "${p.approve}" is not one of: ${APPROVE.join(", ")}.`);
  if (p.via === "manual" && p.post !== "never") problems.push('via "manual" posts nothing: set post to "never".');
  for (const k of REQUIRED[p.via] ?? []) if (!p.keys[k]) problems.push(`via "${p.via}" needs the key \`${k}\`.`);
  return problems;
}

/** One command: known placeholders only, no approval state unless allowed, never a merge, close or push. */
function checkCommand(k, v, approve) {
  const problems = [];
  for (const m of v.matchAll(/\{([^}]+)\}/g)) {
    if (!PLACEHOLDERS.includes(m[1])) problems.push(`\`${k}\`: unknown placeholder {${m[1]}}. Known: ${PLACEHOLDERS.map((x) => `{${x}}`).join(" ")}.`);
  }
  const approves = APPROVES.test(v) || (/\breview\b/i.test(v) && SHORT_APPROVE_FLAG.test(v));
  if (approves && approve !== "allow") {
    problems.push(`\`${k}\` approves or requests changes on the host, and approve is "never". Post a comment review, or set approve to "allow".`);
  }
  if (LANDS.test(v)) problems.push(`\`${k}\` merges, closes or pushes. A review never does that.`);
  return problems;
}

/**
 * Reads the host from the origin remote.
 *
 * @param {string} repo The repository.
 * @returns {string} github, gitlab, bitbucket, azure, other or unknown.
 */
export function hostOf(repo) {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) return "unknown";
  const url = r.stdout.trim();
  if (/github\./i.test(url)) return "github";
  if (/gitlab\./i.test(url)) return "gitlab";
  if (/bitbucket\./i.test(url)) return "bitbucket";
  if (/dev\.azure\.com|visualstudio\.com/i.test(url)) return "azure";
  return url ? "other" : "unknown";
}

/**
 * Finds the nearest workspace folder above a repository.
 *
 * @param {string} repo The repository.
 * @returns {string | null} The workspace folder, or null.
 */
export function findWorkspace(repo) {
  let dir = dirname(resolve(repo));
  for (;;) {
    for (const f of ["AGENTS.md", "CLAUDE.md"]) {
      const file = join(dir, f);
      if (existsSync(file) && /^## Repositories\s*$/m.test(readFileSync(file, "utf8"))) return dir;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Resolves the pointer of a repository.
 *
 * @param {{ repo: string, workspace?: string | null }} options The repository and the workspace folder.
 * @returns {object} The pointer, with `source` (the file, or "default") and `remoteHost`.
 */
export function resolvePointer({ repo, workspace }) {
  const ws = workspace ?? findWorkspace(repo);
  const candidates = [join(repo, POINTER), ...(ws ? [join(ws, POINTER)] : [])];
  const remoteHost = hostOf(repo);
  const file = candidates.find((f) => existsSync(f));
  const p = file ? { source: file, ...parsePointer(readFileSync(file, "utf8")) } : { ...DEFAULT };
  const problems = [...(file ? checkPointer(p) : []), ...checkOutIgnored(repo, p.out)];
  return { ...p, remoteHost, problems };
}

/**
 * The review files hold findings before the owner decides on them: they stay out of git (owner decision
 * D-20261129-e17a). A relative out folder of a git repository must be ignored; an absolute one is the user's choice.
 */
function checkOutIgnored(repo, out) {
  if (isAbsolute(out)) return [];
  const inRepo = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repo, encoding: "utf8" });
  if (inRepo.status !== 0) return [];
  const probe = join(out, "review.md");
  const ignored = spawnSync("git", ["check-ignore", "-q", "--no-index", probe], { cwd: repo });
  return ignored.status === 0 ? [] : [`out "${out}" is not ignored by git: add \`${out.replace(/\/?$/, "/")}\` (or \`.shark/local/\`) to .gitignore.`];
}

function main(argv) {
  const [mode, ...rest] = argv;
  const opt = (name, fallback) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  if (mode === "check" && rest[0] && !rest[0].startsWith("--")) {
    if (!existsSync(rest[0])) {
      console.error(`pr-pointer: ${rest[0]} does not exist.`);
      return 2;
    }
    const problems = checkPointer(parsePointer(readFileSync(rest[0], "utf8")));
    if (problems.length === 0) {
      console.log("pr-pointer: valid.");
      return 0;
    }
    for (const p of problems) console.log(`- ${p}`);
    return 1;
  }
  if (mode === "resolve") {
    const p = resolvePointer({ repo: resolve(opt("repo", process.cwd())), workspace: opt("workspace") ? resolve(opt("workspace")) : null });
    console.log(JSON.stringify(p, null, 2));
    return p.problems.length ? 1 : 0;
  }
  console.error("usage: pr-pointer.mjs resolve [--repo <dir>] [--workspace <dir>]\n       pr-pointer.mjs check <pointer.md>");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
