#!/usr/bin/env node
/**
 * The secrets guard. It reads the command as typed: the guard has no exemption by program or by quote. Each word
 * that names a secret file, or that is a wildcard that can name one, is refused.
 */
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readSecretsPolicy } from "../skills/code-health/scripts/project.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const EXAMPLE_FILES = ["*.example", "*.sample", "*.template"];
const DEBUGGER_TOOL = /^mcp__.*mcp-debugger.*__/;
/** The document reader of shark-overdrive: a mod's tool is `mcp__<plugin>__<name>`, a plugin's server has a prefix. */
const READER_TOOL = /^mcp__(plugin_.+_)?shark-overdrive__show_document$/;
const FILE_TOOLS = { Read: "file_path", Edit: "file_path", MultiEdit: "file_path", Write: "file_path", NotebookEdit: "notebook_path" };

export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      source += ".*";
      while (glob[i + 1] === "*") i++;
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

const WORD_BREAK = /[\s;&|<>()=`"']/;

/** The words of a command, also inside quotes; an option or a variable is not one. */
export function shellTokens(command) {
  return command.split(WORD_BREAK).filter((t) => t && !t.startsWith("-") && !t.startsWith("$"));
}

/**
 * The words with a `*` or `?` outside quotes and not escaped, as the shell joins them: `cat '.'e*` gives `.e*`. It
 * only adds to the words of shellTokens: text in quotes can be a command too (`bash -c 'cat .e*'`).
 */
export function globWords(command) {
  const words = [];
  let word = [];
  for (const ch of [...shellChars(command), null]) {
    if (ch) {
      word.push(ch);
      continue;
    }
    // A quoted or escaped `*` or `?` is a plain character here: `x` keeps it from acting as a wildcard.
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
    if (c === "\\" && quote !== "'") out.push(...escaped(s[++i]));
    else if (c === quote) quote = null;
    else if (quote) out.push({ c, wild: false, quoted: true });
    else if (c === "'" || c === '"') quote = c;
    else out.push(/[\s;&|<>()=`]/.test(c) ? null : { c, wild: isWild(c) });
  }
  return out;
}

/** The character after a backslash; a line that goes on adds none. */
const escaped = (c) => (c === undefined || c === "\n" ? [] : [{ c, wild: false, quoted: true }]);

/** The words that the shell sees with no quoted or escaped character: names typed as paths. */
export function plainWords(command) {
  const words = new Set();
  let word = [];
  for (const ch of [...shellChars(command), null]) {
    if (ch) {
      word.push(ch);
      continue;
    }
    if (word.length && !word.some((x) => x.quoted)) words.add(word.map((x) => x.c).join(""));
    word = [];
  }
  return words;
}

/**
 * The first word of a command that names a secret file, or null. `isText` is true when the match is only in quoted
 * text or a wildcard, where the command can name the file without reading it (D-20261203-09cd).
 */
export function checkBash(command, cwd, projectDir, policy, { wildcards = true } = {}) {
  const plain = plainWords(command);
  for (const token of shellTokens(command)) {
    const rel = toRelative(token, cwd, projectDir);
    const hit = secretFor(rel, policy);
    if (hit) return { path: token, pattern: hit, isText: !plain.has(token) };
  }
  const hit = wildcards ? checkWildcards(command, policy) : null;
  return hit && { ...hit, isText: true };
}

/** A word with a wildcard that can name a secret file. Each word counts, in any program, in quotes or not. */
function checkWildcards(command, policy) {
  const words = [...command.split(WORD_BREAK), ...globWords(command)].filter((w) => /[*?]/.test(w) && basename(w).replace(/[*?]/g, ""));
  for (const word of words) {
    const wordRegex = globToRegExp(basename(word));
    for (const pattern of policy.secrets) {
      const sample = basename(sampleOf(pattern));
      if (wordRegex.test(sample) && !isAllowed(sample, policy)) return { path: word, pattern };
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

/** The file that a call of a file tool or of the document reader names, or undefined. The reader takes `@path` and quotes. */
function filePathOf(tool, args) {
  if (FILE_TOOLS[tool]) return args[FILE_TOOLS[tool]];
  if (!READER_TOOL.test(tool) || typeof args.path !== "string") return undefined;
  return args.path.trim().replace(/^@/, "").replace(/^(["'])(.*)\1$/, "$2");
}

export function decide(input, projectDir) {
  const cwd = input.cwd || projectDir;
  const check = checker(projectDir, cwd);
  const tool = input.tool_name;
  const args = input.tool_input || {};
  const path = filePathOf(tool, args);
  if (path) {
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

const WAY_OUT =
  "If the command only names the file in text or a regex, write the name with a character class (for example " +
  "`[.]env`), write a regex `.*` as `.{0,}` (the same match, no star), or put the command in a script file and run " +
  "the file.";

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
        `from the code. If the user must see the file, tell the user to open it.` +
        (block.isText ? ` ${WAY_OUT}` : "") +
        "\n",
    );
    process.exit(2);
  });
}

if (isMain(import.meta.url)) main();
