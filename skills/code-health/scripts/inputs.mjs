/**
 * What the commands of a row read besides the analyzed code (rules, tool configuration), for the caches of
 * shark:code-health. A cache key needs all of it, so `isListed` says whether the list is complete: a project's own
 * script, or a tool that is not known, can read any file, and its results are not cached.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isSource, rulePaths, RULE_TOOLS } from "./languages.mjs";
import { allPrograms, programsOf, simpleCommands } from "./programs.mjs";
import { hash } from "./sarif.mjs";

/** The configuration that the known analyzers find without a name in the command. */
const TOOL_CONFIGS = ["whitelizer.txt", ".bandit", ".semgrepignore", ".opengrepignore"];
/** Text tools that read only what the command names. */
const TEXT_TOOLS = new Set("echo printf true cat tee sort uniq sed awk grep tail head tr cut jq".split(" "));
const FILE_TOOLS = new Set(["lizard", "bandit"]);
const INTERPRETERS = /^(node|deno|bun|python[\d.]*|ruby|perl|sh|bash|zsh|dash)$/;
/** Shell text whose value is not in the command: a variable, a glob, home, another folder. */
const EXPANSION = /[$`*?~]/;

const CONFIG_NAME = /^\.|\.(jsonc?|json5|ya?ml|toml|ini|cfg|conf|xml|properties|rego|ql)$|config\.[\w.]+$|rc\.[cm]?js$|\.conf\.\w+$/i;
const SKIPPED = new Set([".git", "node_modules", "__pycache__"]);
const MAX_FILES = 5000;
const MAX_HASHED = 1024 * 1024;

function statOf(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function realOf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const isInside = (path, root) => path === root || path.startsWith(`${root}/`);

/** One line for a file: its path and content. A file too large to hash keeps its size and time. */
function stampOf(path) {
  const s = statOf(path);
  if (!s) return `${path}:gone`;
  const isHashed = s.isFile() && s.size <= MAX_HASHED;
  return isHashed ? `${path}:${hash(readable(() => readFileSync(path), "unreadable"))}` : `${path}:${s.size}:${s.mtimeMs}`;
}

/** What `read` gives, or `none` for a file or folder that this user may not read: the analyzer reads as the same user. */
function readable(read, none) {
  try {
    return read();
  } catch {
    return none;
  }
}

/** An input file in the list of a walk; null when there are too many to read. */
function counted(path, walk) {
  walk.count += 1;
  return walk.count > MAX_FILES ? null : [path];
}

/**
 * The inputs at or below a path, links followed: a file that the path names, and the files of a folder that are not
 * source code. Null when there are too many to read.
 */
function filesUnder(path, walk = { seen: new Set(), count: 0 }, isNamed = true) {
  const s = statOf(path);
  const real = realOf(path);
  if (!s || walk.seen.has(real)) return [];
  walk.seen.add(real);
  if (s.isDirectory()) return filesIn(path, walk);
  return s.isFile() && (isNamed || !isSource(path)) ? counted(path, walk) : [];
}

/** The inputs in a folder (filesUnder). */
function filesIn(path, walk) {
  const out = [];
  for (const name of readable(() => readdirSync(path), []).filter((n) => !SKIPPED.has(n))) {
    const files = filesUnder(join(path, name), walk, false);
    if (files === null) return null;
    out.push(...files);
  }
  return out;
}

const EXCLUDES = /^--exclude(-dir)?$/;
const EXCLUDES_VALUE = /^--exclude(-dir)?=/;

/** The words of a command, without the folders that an option excludes: the tool does not read them. */
const readWords = (words) => words.filter((word, i) => !EXCLUDES.test(words[i - 1] ?? "") && !EXCLUDES_VALUE.test(word));

/** The paths that exist and that a command names, its options' values too. */
function pathsOf(root, cmd) {
  const words = [...simpleCommands(cmd), ...programsOf(cmd).map((p) => p.words)].flatMap(readWords);
  const values = words.map((w) => w.replace(/^--?[\w-]+=/, "")).filter((w) => w && !w.includes("{"));
  return [...new Set(values)].map((w) => resolve(root, w)).filter((p) => statOf(p));
}

/** The paths outside the project that a command names. The folder of the project itself is the analyzed code. */
const namedPaths = (root, cmd) => pathsOf(root, cmd).filter((p) => !isInside(root, p));

/** The folders and files inside the project that a command names, the project folder itself not counted. */
const namedInside = (root, cmd) => pathsOf(root, cmd).filter((p) => p !== root && isInside(root, p));

/**
 * The configuration files of the project that a tool can find without a name in the command: the ones at the root,
 * and the ones in the folders that the command names (D-20261203-298b).
 */
function projectConfigs(root, scopes) {
  const r = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const files = r.status === 0 ? r.stdout.split("\0") : readdirSync(root);
  const isInScope = (f) => !f.includes("/") || scopes.some((scope) => isInside(join(root, f), scope));
  return files.filter((f) => f && !f.startsWith(".shark/") && CONFIG_NAME.test(basename(f)) && isInScope(f)).map((f) => join(root, f));
}

const isKnownTool = ({ name }) => FILE_TOOLS.has(name) || RULE_TOOLS.has(name) || TEXT_TOOLS.has(name);

/** Whether a rule tool reads only rules on this machine, outside the analyzed code. */
function hasLocalRules(root, words) {
  const paths = rulePaths(words).map((p) => resolve(root, p));
  return paths.length > 0 && paths.every((p) => statOf(p) && !isInside(root, p));
}

/** Whether a program is an interpreter that runs a script outside the project, named without options before it. */
function runsOutsideScript(root, { name, words }) {
  const script = resolve(root, words[1] ?? ".");
  return INTERPRETERS.test(name) && Boolean(statOf(script)?.isFile()) && !isInside(realOf(script), realOf(root));
}

/** Whether a program is a tool that finds configuration files itself: not a known tool, not a script outside the project. */
const readsConfigs = (root, program) => !isKnownTool(program) && !runsOutsideScript(root, program);

function isListedProgram(root, program) {
  if (RULE_TOOLS.has(program.name)) return hasLocalRules(root, program.words);
  return isKnownTool(program) || runsOutsideScript(root, program);
}

function isListedCommand(root, cmd) {
  const programs = allPrograms(cmd);
  return !EXPANSION.test(cmd) && programs.length > 0 && programs.every((p) => isListedProgram(root, p));
}

/** The inputs of the commands of one run, by project: the stamp is computed one time for each run. */
const RUNS = new WeakMap();

function computeInputs(root, cmds) {
  const folders = [join(root, ".shark", "rules"), ...TOOL_CONFIGS.map((f) => join(root, f)), ...cmds.flatMap((c) => namedPaths(root, c))];
  const lists = folders.map((p) => filesUnder(p));
  const isListed = lists.every((list) => list !== null) && cmds.every((c) => isListedCommand(root, c));
  let stamp = null;
  return {
    isListed,
    get stamp() {
      if (stamp === null) {
        const configs = cmds.flatMap(allPrograms).some((p) => readsConfigs(root, p)) ? projectConfigs(root, cmds.flatMap((c) => namedInside(root, c))) : [];
        const named = [...new Set(lists.flatMap((list) => list ?? []))].sort();
        stamp = hash([...named, ...configs.sort()].map(stampOf).join("\n"));
      }
      return stamp;
    },
  };
}

/**
 * The inputs of the commands of a row.
 *
 * @param {string} root The root folder of the project.
 * @param {string[]} cmds The commands.
 * @param {object} [run] The project of the run. The inputs of the same commands are then computed one time.
 * @returns {{ stamp: string, isListed: boolean }} `stamp` changes with the content of a rule or a configuration
 *   file, and is read only on demand. `isListed` is false when the commands can read other files too.
 */
export function analysisInputs(root, cmds, run = null) {
  if (!run) return computeInputs(root, cmds);
  const runs = RUNS.get(run) ?? new Map();
  RUNS.set(run, runs);
  const key = JSON.stringify([root, cmds]);
  if (!runs.has(key)) runs.set(key, computeInputs(root, cmds));
  return runs.get(key);
}
