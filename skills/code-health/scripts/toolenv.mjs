/**
 * The shark tool folder: the analyzers and the Python debug adapter that shark installs for the user, the same on
 * each machine and kept across plugin updates.
 *
 *   <data>/bin       Opengrep (the release binary, SHA-256 checked)
 *   <data>/venv      a Python virtual environment with the pinned Lizard (hash checked)
 *   <data>/debugpy   the pinned pure-Python debugpy, for the project's own interpreter through PYTHONPATH
 *
 * <data> is the plugin data folder that Claude Code gives to hooks and MCP servers (`CLAUDE_PLUGIN_DATA`,
 * `~/.claude/plugins/data/<plugin>-<marketplace>/`). A script that the agent runs by hand does not get that variable.
 * So the SessionStart hook records the plugin root in the data folder, and a script finds the folder that has a record
 * of its own plugin root. Every copy of the kit that is loaded with --plugin-dir shares one data folder, so each root
 * has its own record file (`plugin-roots/<hash>`). `plugin-root` holds the last root, for older readers.
 * `sessions/<session id>` holds the root of each session, so that the side pane reads the kit of its own session.
 * Without a record: the folder from the install path of the plugin.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const id = (s) => s.replace(/[^\w.-]/g, "-");
const RECORD = "plugin-root"; // the last root
const RECORDS = "plugin-roots"; // one file for each root
const SESSIONS = "sessions"; // one file for each session
const SESSION_DAYS = 7;

const recordName = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);

function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export const configDir = (env) => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");

/**
 * SessionStart: writes the plugin root into the data folder, so that a script run by hand finds the folder.
 *
 * @param {object} env The environment; without `CLAUDE_PLUGIN_DATA` nothing is written.
 * @param {string} pluginRoot The root of this kit.
 * @param {string} [sessionId] The id of the session, from the hook input; it gets its own record.
 * @returns {boolean} Whether the records were written.
 */
export function recordDataDir(env = process.env, pluginRoot = PLUGIN_ROOT, sessionId = undefined) {
  if (!env.CLAUDE_PLUGIN_DATA) return false;
  mkdirSync(env.CLAUDE_PLUGIN_DATA, { recursive: true });
  const root = real(pluginRoot);
  const records = join(env.CLAUDE_PLUGIN_DATA, RECORDS);
  mkdirSync(records, { recursive: true });
  writeFileSync(join(records, recordName(root)), `${root}\n`);
  writeFileSync(join(env.CLAUDE_PLUGIN_DATA, RECORD), `${root}\n`);
  removeDeadRecords(records);
  if (sessionId) recordSession(join(env.CLAUDE_PLUGIN_DATA, SESSIONS), id(sessionId), root);
  return true;
}

/** Writes the root of one session, and removes the session records older than SESSION_DAYS. */
function recordSession(sessions, name, root) {
  mkdirSync(sessions, { recursive: true });
  const oldest = Date.now() - SESSION_DAYS * 24 * 60 * 60 * 1000;
  for (const other of readdirSync(sessions)) {
    const path = join(sessions, other);
    if (statSync(path).mtimeMs < oldest) rmSync(path, { force: true });
  }
  writeFileSync(join(sessions, name), `${root}\n`);
}

/** Removes the records of kit copies that are gone, so the folder does not grow. */
function removeDeadRecords(records) {
  for (const name of readdirSync(records)) {
    const recordedRoot = readRecord(join(records, name));
    if (recordedRoot && !existsSync(recordedRoot)) rmSync(join(records, name), { force: true });
  }
}

/** The root that a record file holds, or null. */
function readRecord(path) {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** The data folder that has a record of this plugin root, or null. */
function recorded(env, root) {
  const base = join(configDir(env), "plugins", "data");
  let names = [];
  try {
    names = readdirSync(base);
  } catch {
    return null;
  }
  const hasRecord = (data) => readRecord(join(data, RECORDS, recordName(root))) === root || readRecord(join(data, RECORD)) === root;
  return names.map((name) => join(base, name)).find(hasRecord) ?? null;
}

/** The plugin data folder of shark. */
export function dataDir(env = process.env, pluginRoot = PLUGIN_ROOT) {
  if (env.CLAUDE_PLUGIN_DATA) return env.CLAUDE_PLUGIN_DATA;
  const root = real(pluginRoot);
  const found = recorded(env, root);
  if (found) return found;
  // An installed plugin: <config>/plugins/cache/<marketplace>/<plugin>/<version>.
  const m = /^(.*)[\\/]plugins[\\/]cache[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/][^\\/]+$/.exec(root);
  if (m) return join(m[1], "plugins", "data", `${id(m[3])}-${id(m[2])}`);
  // A plugin loaded from a folder (development, evals).
  return join(configDir(env), "plugins", "data", "shark-local");
}

export function toolDirs(data = dataDir()) {
  return { data, bin: join(data, "bin"), venvBin: join(data, "venv", "bin"), debugpy: join(data, "debugpy") };
}

const prepend = (dirs, value) => [...dirs, ...(value ? value.split(delimiter).filter((p) => p && !dirs.includes(p)) : [])].join(delimiter);

const append = (dirs, value) => {
  const own = value ? value.split(delimiter).filter(Boolean) : [];
  return [...own, ...dirs.filter((d) => !own.includes(d))].join(delimiter);
};

/**
 * Gives `env` with the tool folders on PATH, when they exist.
 *
 * @param env - The environment to extend.
 * @param data - The plugin data folder.
 * @param options - Set `last` to put the tool folders after the PATH of the project, so its own `python` runs first.
 * @returns A copy of `env` with the new PATH.
 */
export function toolEnv(env = process.env, data = dataDir(env), { last = false } = {}) {
  const t = toolDirs(data);
  const dirs = [t.bin, t.venvBin].filter((d) => existsSync(d));
  if (!dirs.length) return { ...env };
  return { ...env, PATH: (last ? append : prepend)(dirs, env.PATH) };
}

/** `env` with the shark debugpy first on PYTHONPATH, when it is installed: any Python can then `import debugpy`. */
export function debugpyEnv(env = process.env, data = dataDir(env)) {
  const t = toolDirs(data);
  return existsSync(join(t.debugpy, "debugpy")) ? { ...env, PYTHONPATH: prepend([t.debugpy], env.PYTHONPATH) } : { ...env };
}
