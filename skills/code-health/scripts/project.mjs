/**
 * The project file of a repository: the one reader of the kit (D-20261130-05b1). A section comes from the first file
 * that has it: CLAUDE.md, then AGENTS.md. The hooks, the code-health scripts and the review scripts import it; the
 * shark-overdrive pane asks `health.mjs project --json`. It imports only Node built-ins, because the secrets guard
 * loads it before each tool call.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// A file of this machine, not committed: its rows win, key by key, over the project file's. For a repository whose
// project file is shared text (a template), or a person who tries rows first. This machine's rows: .shark/local/
// (shark:init adds it to .gitignore), then the older names.
export const LOCAL_FILES = [".shark/local/AGENTS.md", "AGENTS.local.md", "CLAUDE.local.md"];

/** The main working tree of a linked worktree, read from its `.git` file without git; null for any other folder. */
function mainTreeOf(root) {
  try {
    const gitDir = resolve(root, /^gitdir:\s*(.+)$/m.exec(readFileSync(join(root, ".git"), "utf8"))[1].trim());
    const common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
    return basename(common) === ".git" ? dirname(common) : null;
  } catch {
    return null;
  }
}

/**
 * The file of this machine (LOCAL_FILES): in the root, else in the main working tree, because a linked worktree has no
 * copy of a file that is not committed (T-20261210-d0ae).
 *
 * @param root - The project root.
 * @returns `{ file, text }`, or null. `file` is relative to the root, or absolute for the file of the main working tree.
 * @example localFileOf("/repo/.claude/worktrees/lane") // { file: "/repo/.shark/local/AGENTS.md", text: "..." }
 */
export function localFileOf(root) {
  for (const dir of [root, mainTreeOf(root)].filter(Boolean)) {
    for (const name of LOCAL_FILES) {
      try {
        return { file: dir === root ? name : join(dir, name), text: readFileSync(join(dir, name), "utf8") };
      } catch {
        // not in this folder
      }
    }
  }
  return null;
}

/** The project files at the root, the first one first. */
export const ROOT_FILES = ["CLAUDE.md", "AGENTS.md"];
/** All project files; `.claude/CLAUDE.md` comes last and does not count for the secrets guard. */
const PROJECT_FILES = [...ROOT_FILES, ".claude/CLAUDE.md"];

/** The text of a `## <name>` section up to the next `## `, or null. */
export function sectionOf(text, name) {
  const m = new RegExp(`^##\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^##\s/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** The project files that exist in a folder and can be read: { file, text }, in order. A file that cannot be read is skipped. */
function filesIn(dir, names = PROJECT_FILES) {
  return names.flatMap((file) => {
    try {
      return [{ file, text: readFileSync(join(dir, file), "utf8") }];
    } catch {
      return [];
    }
  });
}

/** A section and the file it comes from, or null. */
export function projectSection(dir, name) {
  for (const { file, text } of filesIn(dir)) {
    const own = sectionOf(text, name);
    if (own !== null) return { file, text: own };
  }
  return null;
}

/** All project files as one text. sectionOf finds the section of the first file; the mark ends the last section of each. */
export const projectText = (dir) => filesIn(dir).map(({ text }) => text).join("\n\n## (end of file)\n\n");

/** The project file to name in a message: the first with one of the sections, else the first that exists, or null. */
export function projectFile(dir, sections) {
  const files = filesIn(dir);
  return (files.find(({ text }) => sections.some((name) => sectionOf(text, name) !== null)) ?? files[0])?.file ?? null;
}

/** The nearest folder with `.git` at or above `dir`, else `dir`. */
export function findRoot(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return resolve(dir);
  }
}

/** The cells of a Markdown table line, or null for another line. */
export function cells(line) {
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  return t.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
}

export const unquote = (s) => s.replace(/^`|`$/g, "").trim();

const isDivider = (row) => /^-+$/.test(row[0].replace(/[: ]/g, ""));

/** The rows of the first table of a section, without its header; the examples table below it is guidance. */
function firstTable(body) {
  const lines = body.split("\n").map(cells);
  const start = lines.findIndex((row) => row && row.length > 1 && isDivider(row));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.indexOf(null);
  return (end === -1 ? rest : rest.slice(0, end)).filter((row) => row.length > 1);
}

/** The rows of the `Key | Value` table of a section as { key: value }, the cell text without its backticks. */
export function keyValueRows(text, name) {
  return Object.fromEntries(firstTable(sectionOf(text, name) ?? "").map(([key, value]) => [unquote(key), unquote(value)]));
}

/** The commands of one cell: its code spans, or its text; a `&&` makes two. */
function commandsOf(cell) {
  const spans = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  return (spans.length ? spans : [cell]).flatMap((s) => s.split(/\s&&\s/)).map((s) => s.trim()).filter(Boolean);
}

/** The first `<name>` in a command: the place for the values that a row takes (`gate:scoped <paths>`). */
export const PLACEHOLDER = /<[^<>\s][^<>]*>/;

/** Whether a command of a row has a placeholder, so that the row needs values. */
export const hasPlaceholder = (command) => PLACEHOLDER.test(command);

const isPlaceholder = (cmds) => !cmds.length || cmds.some((s) => /^<.*>$/.test(s)) || cmds.every((s) => /^none$/i.test(s));

/** The `## Commands` rows as { key: [command, ...] }. A row whose value is a placeholder or "none" is left out. */
export function readCommands(text) {
  const out = {};
  for (const [key, cell] of firstTable(sectionOf(text, "Commands") ?? "")) {
    const cmds = commandsOf(cell);
    if (!isPlaceholder(cmds)) out[unquote(key).replace(/\s.*$/, "")] = cmds;
  }
  return out;
}

/** Whether the `## Commands` row of a key says "none": the project turned that check off. */
export function isNoneRow(text, key) {
  return firstTable(sectionOf(text, "Commands") ?? "").some(([k, cell]) => unquote(k).replace(/\s.*$/, "") === key && /^`?none`?$/i.test(cell.trim()));
}

/** The rows of `## Repositories` (a multi-repo workspace): { name, path }, the path made absolute. */
export function repositories(text, root) {
  const out = [];
  for (const line of (sectionOf(text, "Repositories") ?? "").split("\n")) {
    const [name, path] = (cells(line) ?? []).map(unquote);
    if (name && path && name !== "Name" && !/^:?-+:?$/.test(name) && !path.startsWith("<")) out.push({ name, path: resolve(root, path) });
  }
  return out;
}

/** The nearest folder above a repository whose project file has `## Repositories`, or null. */
export function findWorkspace(repo) {
  for (let dir = dirname(resolve(repo)); ; dir = dirname(dir)) {
    if (projectSection(dir, "Repositories") !== null) return dir;
    if (dirname(dir) === dir) return null;
  }
}

// ---------------------------------------------------------------- ## Secrets

const DEFAULT_SECRETS = [".env", ".env.*", "secrets/**", "*.pem", "*.key"];
const DEFAULT_EXCEPTIONS = [];

function listAfter(label, text) {
  const line = text.split("\n").find((l) => l.toLowerCase().includes(label));
  if (!line) return null;
  const tail = line.slice(line.toLowerCase().indexOf(label) + label.length).split(/(?:the only )?exception/i)[0];
  const quoted = [...tail.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
  const items = (quoted.length ? quoted : [tail])
    .flatMap((q) => q.split(","))
    .map((s) => s.replace(/[<>]/g, "").replace(/\.$/, "").trim())
    .filter(Boolean);
  if (items.some((s) => /^(none|nothing)$/i.test(s))) return [];
  return items;
}

/** The section under a heading that is exactly `## Secrets`, up to the next `## `, or null. sectionOf also takes `##  Secrets`. */
const exactSecretsSection = (text) => /^## Secrets\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? null;

/**
 * The secrets policy of a folder: the first root file with a filled list, else the shark default list. The heading must
 * be exactly `## Secrets`: a loose match could replace the default list by a shorter one.
 */
export function readSecretsPolicy(dir) {
  for (const { file, text } of filesIn(dir, ROOT_FILES)) {
    const own = exactSecretsSection(text);
    const secrets = own === null ? null : listAfter("never read or write:", own);
    if (secrets !== null) return { secrets, exceptions: listAfter("exception:", own) ?? [], source: `${file} › ## Secrets` };
  }
  return { secrets: DEFAULT_SECRETS, exceptions: DEFAULT_EXCEPTIONS, source: "the shark default list" };
}
