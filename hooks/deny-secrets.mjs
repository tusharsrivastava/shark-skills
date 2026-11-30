#!/usr/bin/env node
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readSecretsPolicy } from "../skills/code-health/scripts/project.mjs";

const EXAMPLE_FILES = ["*.example", "*.sample", "*.template"];
const DEBUGGER_TOOL = /^mcp__.*mcp-debugger.*__/;
const FILE_TOOLS = { Read: "file_path", Edit: "file_path", MultiEdit: "file_path", Write: "file_path", NotebookEdit: "notebook_path" };

export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      source += ".*";
      i++;
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

export const readPolicy = readSecretsPolicy;

function matches(pattern, relPath) {
  const regex = globToRegExp(pattern);
  if (!pattern.includes("/")) return regex.test(basename(relPath));
  const parts = relPath.split("/");
  return parts.some((_, i) => regex.test(parts.slice(i).join("/")));
}

function isAllowed(relPath, policy) {
  return [...EXAMPLE_FILES, ...policy.exceptions].some((p) => matches(p, relPath));
}

export function secretFor(relPath, policy) {
  if (isAllowed(relPath, policy)) return null;
  return policy.secrets.find((p) => matches(p, relPath)) ?? null;
}

function toRelative(path, cwd, projectDir) {
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const rel = relative(projectDir, abs);
  return rel.startsWith("..") ? abs.replace(/^\/+/, "") : rel;
}

function stringsIn(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
}

function sampleOf(pattern) {
  return pattern.replace(/\*\*/g, "x").replace(/[*?]/g, "x");
}

export function shellTokens(command) {
  return command
    .split(/[\s;&|<>()=`"']+/)
    .map((t) => t.trim())
    .filter((t) => t && !t.startsWith("-") && !t.startsWith("$"));
}

/** The command without the bodies of its heredocs: the shell never expands a glob in a heredoc body. */
function withoutHeredocBodies(command) {
  const lines = command.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    for (const m of lines[i].matchAll(/<<(-?)\s*(['"]?)([\w.-]+)\2/g)) {
      const end = (l) => (m[1] ? l.replace(/^\t+/, "") : l) === m[3];
      while (i + 1 < lines.length && !end(lines[i + 1])) i++;
      i++;
    }
  }
  return out.join("\n");
}

/**
 * The words of a command that the shell expands as globs: a `*` or `?` outside quotes, not escaped, and not in a
 * heredoc body. A regex such as `'s/.*=//'` is not one; `cat .*` is. Words split as shellTokens splits them.
 */
export function globWords(command) {
  const words = [];
  let word = [];
  for (const ch of [...shellChars(withoutHeredocBodies(command)), null]) {
    if (ch) {
      word.push(ch);
      continue;
    }
    // A quoted or escaped `*` or `?` is a plain character: `x` keeps it from acting as a wildcard below.
    if (word.some((x) => x.wild)) words.push(word.map((x) => (x.wild || !isWild(x.c) ? x.c : "x")).join(""));
    word = [];
  }
  return words.filter((w) => !w.startsWith("-") && !w.startsWith("$"));
}

const isWild = (c) => c === "*" || c === "?";

/**
 * The characters that the shell sees after quotes and escapes, in order: { c, wild } (wild: a `*` or `?` outside
 * quotes and not escaped), or null where a word ends (as shellTokens splits).
 */
function shellChars(s) {
  const out = [];
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else out.push({ c, wild: false });
    } else if (c === "\\") out.push({ c: s[++i] ?? "", wild: false });
    else if (c === "'" || c === '"') quote = c;
    else out.push(/[\s;&|<>()=`]/.test(c) ? null : { c, wild: isWild(c) });
  }
  return out;
}

export function checkBash(command, cwd, projectDir, policy, { wildcards = true } = {}) {
  for (const token of shellTokens(command)) {
    const rel = toRelative(token, cwd, projectDir);
    const hit = secretFor(rel, policy);
    if (hit) return { path: token, pattern: hit };
  }
  // Only the words that the shell expands can name a secret file by a wildcard.
  for (const token of wildcards ? globWords(command) : []) {
    if (basename(token).replace(/[*?]/g, "")) {
      const tokenRegex = globToRegExp(basename(token));
      for (const pattern of policy.secrets) {
        const sample = basename(sampleOf(pattern));
        if (tokenRegex.test(sample) && !isAllowed(sample, policy)) {
          return { path: token, pattern };
        }
      }
    }
  }
  return null;
}

/** The root of the git repository that holds `abs` (a folder with `.git`), or null. */
export function repoRootOf(abs) {
  for (let dir = dirname(abs); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The checks for one hook call. The list of the session folder (the project, or a multi-repo workspace) applies to
 * every path. A path in another git repository (inside the workspace or next to it) also gets the list of that
 * repository's own project file: both lists apply, so a repository can only add to the workspace list.
 */
function checker(projectDir, cwd) {
  const policy = readPolicy(projectDir);
  const home = resolve(projectDir);
  const repos = new Map();
  const repoPolicy = (root) => {
    if (!repos.has(root)) {
      const own = readPolicy(root);
      repos.set(root, own.source !== "the shark default list" ? own : null);
    }
    return repos.get(root);
  };
  const inRepo = (path) => {
    const abs = isAbsolute(path) ? path : resolve(cwd, path);
    const root = repoRootOf(abs);
    if (!root || resolve(root) === home) return null;
    const own = repoPolicy(root);
    const rel = relative(root, abs);
    if (!own || !own.secrets.length || rel.startsWith("..")) return null;
    const pattern = secretFor(rel, own);
    return pattern ? { pattern, source: `${relative(home, root) || root}/${own.source}` } : null;
  };
  return {
    path(path) {
      const pattern = secretFor(toRelative(path, cwd, projectDir), policy);
      return pattern ? { pattern, source: policy.source } : inRepo(path);
    },
    text(text, wildcards) {
      const hit = policy.secrets.length ? checkBash(text, cwd, projectDir, policy, { wildcards }) : null;
      if (hit) return { ...hit, source: policy.source };
      for (const token of shellTokens(text)) {
        const own = inRepo(token);
        if (own) return { path: token, ...own };
      }
      return null;
    },
  };
}

export function decide(input, projectDir) {
  const cwd = input.cwd || projectDir;
  const check = checker(projectDir, cwd);
  const tool = input.tool_name;
  const args = input.tool_input || {};
  if (FILE_TOOLS[tool]) {
    const path = args[FILE_TOOLS[tool]];
    if (!path) return null;
    const hit = check.path(path);
    return hit ? { tool, path, ...hit } : null;
  }
  if (tool === "Grep") {
    for (const path of [args.path, args.glob].filter(Boolean)) {
      const hit = check.path(path);
      if (hit) return { tool, path, ...hit };
    }
    return null;
  }
  if (DEBUGGER_TOOL.test(tool)) {
    for (const text of stringsIn(args)) {
      const hit = check.text(text, false);
      if (hit) return { tool, ...hit };
    }
    return null;
  }
  if (tool === "Bash" && args.command) {
    const hit = check.text(args.command, true);
    return hit ? { tool, ...hit } : null;
  }
  return null;
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.stderr.write("shark deny-secrets: the hook input is not JSON. The tool call continues.\n");
      process.exit(1);
    }
    const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const block = decide(input, projectDir);
    if (!block) process.exit(0);
    process.stderr.write(
      `shark blocked ${block.tool} on \`${block.path}\`: it matches the secret pattern \`${block.pattern}\` ` +
        `in ${block.source}. Do not read or write this file. Get the setting names from an example file or ` +
        `from the code. If the user must see the file, tell the user to open it.\n`,
    );
    process.exit(2);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
