#!/usr/bin/env node
// Checks that the tools behind the shark hooks, guards and MCP server work in this project.
//
//   node doctor.mjs [--json] [--no-smoke] [--overdrive] [--root <dir>]
//
// --overdrive: the session has the shark-overdrive mod (a mod that `--plugin-dir` loads is in no file that this script
// can read). An installed mod needs no option.
//
// It finds the languages of the repository, then checks each part: the mcp-debugger server and the debug adapter of
// each language, the code-health analyzers, rules, rows and baseline, and the guard sections of AGENTS.md. Each item
// that is not ok has a fix: a pinned install command, a file to copy, or a row to add. The script never installs or
// writes anything: init and /shark:doctor show the fixes and run them after the user says yes.
//
// Opengrep, Lizard and debugpy come from the shark tool folder (toolenv.mjs: the plugin data folder), which
// install-tools.sh fills. A tool on the PATH of the machine, or debugpy in the project environment, also counts.
//
// Exit codes: 0 every item ok (warnings allowed), 1 an item is missing or failed, 2 usage error.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { coveredLanguages, LANGS, LOCAL_FILES, cmdFile, loadProject, mainLanguages, projectOptedIn, SECURITY_TOOLS, securityProgram, STARTER_RULES } from "../../code-health/scripts/health.mjs";
import { readSecretsPolicy, sectionOf } from "../../code-health/scripts/project.mjs";
import { configDir, dataDir, debugpyEnv, PLUGIN_ROOT, toolEnv } from "../../code-health/scripts/toolenv.mjs";
import { isMain } from "../../code-health/scripts/main.mjs";

export { PLUGIN_ROOT };

/** Pinned versions. Each one was at least two weeks old when it was pinned (2026-11-22). */
export const PINS = {
  opengrep: "1.33.1", // signed release binary; 1.30.1 and older have the 2026-11-10 advisories
  opengrepMinSafe: "1.30.2",
  lizard: "1.25.0",
  debugpy: "1.8.22",
  delve: "v1.27.2",
  typst: "0.15.1", // shark-overdrive reader only; released 2026-07-17
};

export { STARTER_RULES };
const IGNORE_DIRS = new Set([".git", "node_modules", ".venv", "venv", "vendor", "dist", "build", "target", "__pycache__", ".shark", "testdata", "fixtures", "_fixtures"]);

// ---------------------------------------------------------------- helpers

function run(cmd, args, { cwd, env, timeout = 15000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout });
  return { ok: r.status === 0, status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), missing: r.error?.code === "ENOENT" };
}

/** "1.33.1" from any text that holds a version. */
export function versionOf(text) {
  return /v?(\d+\.\d+(?:\.\d+)?)/.exec(text ?? "")?.[1] ?? null;
}

export function cmpVersion(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The tracked and untracked (not ignored) files; a walk when the folder is not a git repository. */
export function listFiles(root) {
  const r = run("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root });
  if (r.ok) return r.out.split("\n").filter(Boolean);
  const out = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), p);
      else out.push(p);
      if (out.length > 20000) return;
    }
  };
  walk(root, "");
  return out;
}

/** { language: [files] } for the languages of the repository, most files first. */
export function detectLanguages(files) {
  const out = {};
  for (const f of files) {
    if (f.split("/").some((part) => IGNORE_DIRS.has(part))) continue;
    for (const [lang, re] of Object.entries(LANGS)) {
      if (re.test(f)) (out[lang] ??= []).push(f);
    }
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1].length - a[1].length));
}

/** The project's Python: a virtual environment in the root, else python3. */
export function projectPython(root) {
  for (const v of [".venv", "venv", "env"]) {
    const p = join(root, v, "bin", "python");
    if (existsSync(p)) return { cmd: p, venv: v };
  }
  return { cmd: "python3", venv: null };
}

function which(name, env) {
  const r = run("sh", ["-c", `command -v ${name}`], { env });
  return r.ok ? r.out.split("\n")[0] : null;
}

/** The fix that installs one tool into the shark tool folder. */
function toolFix(tool, data) {
  return { kind: "install", command: `sh "${join(PLUGIN_ROOT, "skills/init/scripts/install-tools.sh")}" --dir "${data}" ${tool}`, scope: "shark tool folder" };
}

/**
 * The check of the one machine need of install-tools.sh: python3 3.9 or later, with the venv module. Without it the item
 * has the status `lacking`: the worst status of the items whose install needs it, so a warn (bandit) never becomes more.
 */
function checkPythonVenv(env, lacking) {
  const r = run("python3", ["-c", "import sys, venv, ensurepip; print(sys.version.split()[0]); sys.exit(0 if sys.version_info >= (3, 9) else 3)"], { env });
  if (r.ok) return item("tools", "python3 venv", "ok", `python3 ${versionOf(r.out)} with venv: install-tools.sh makes the shark environment`);
  const why = r.missing ? "python3 not found" : r.status === 3 ? `python3 ${versionOf(r.out)} is older than 3.9` : "python3 has no venv module";
  return item("tools", "python3 venv", lacking, `${why}: Lizard, debugpy and bandit install into a shark virtual environment`, {
    kind: "install", command: "Install Python 3.9 or later with venv (Debian and Ubuntu: the python3-venv package)", scope: "machine",
  });
}

const BANDIT_PYTHON = "3.10.0";

/** The version of the Python that install-tools.sh uses for bandit: the shark environment if it exists, else python3. */
function banditPythonVersion(env, data) {
  const venvPython = join(data, "venv", "bin", "python");
  const r = run(existsSync(venvPython) ? venvPython : "python3", ["-c", "import sys; print(sys.version.split()[0])"], { env });
  return r.ok ? versionOf(r.out) : null;
}

/**
 * Replaces the bandit install by the need of Python 3.10 when the Python that would run it is older.
 * Decision D-20261201-343a: the fix that cannot work is not offered.
 */
function needPython310(checks, env, data) {
  const isBandit = (i) => i.fix?.command.includes("install-tools.sh") && / bandit(;|$)/.test(i.fix.command);
  if (!checks.some(isBandit)) return checks;
  const version = banditPythonVersion(env, data);
  if (version === null || cmpVersion(version, BANDIT_PYTHON) >= 0) return checks;
  const fix = { kind: "install", command: `Install Python 3.10 or later (python3 is ${version}), then run the doctor again`, scope: "machine" };
  return checks.map((i) => (isBandit(i) ? { ...i, detail: `${i.detail}; bandit needs Python 3.10 or later, but python3 is ${version}`, fix } : i));
}

// ---------------------------------------------------------------- checks

const item = (area, name, status, detail, fix = null) => ({ area, item: name, status, detail, ...(fix ? { fix } : {}) });

const DEBUGGER_OPTION = "mcpDebuggerVersion";
const EXACT_VERSION = /^\d+\.\d+\.\d+(-[\w.]+)?$/;
const debuggerPackage = (version) => `@debugmcp/mcp-debugger@${version}`;

/**
 * The versions of the mcp-debugger server: `tested` is the default of the plugin option, `active` the value of the user
 * or that default. The key of the options is `<plugin>@<marketplace>`, and the data folder has the same name with `-`.
 */
function debuggerVersions(env, data) {
  const tested = readJson(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"))?.userConfig?.[DEBUGGER_OPTION]?.default;
  const configs = readJson(join(configDir(env), "settings.json"))?.pluginConfigs ?? {};
  const key = Object.keys(configs).find((name) => name.replace(/[^\w.-]/g, "-") === basename(data));
  return { tested, active: configs[key]?.options?.[DEBUGGER_OPTION] ?? tested };
}

const isExact = (version) => typeof version === "string" && EXACT_VERSION.test(version);

const SERVER_SCRIPT = join(PLUGIN_ROOT, "skills/debug-rca/scripts/debugger-server.sh");

/** Runs the server in the project as a session does, but only when npx has installed it: this check installs nothing. */
const runServer = (version, args, { root, env }) => run("sh", [SERVER_SCRIPT, "--installed", version, ...args], { cwd: root, env, timeout: 30000 });

/** The command of the first start, which installs the server and its CodeLLDB package from the network. */
const firstStart = (version) => `sh "${SERVER_SCRIPT}" ${version} --help`;

function checkMcpServer({ root, env, versions: { tested, active } }) {
  const name = "mcp-debugger server";
  if (!which("npx", env)) {
    return item("debugger", name, "missing", "npx not found: the server starts with npx", { kind: "install", command: "Install Node.js 22 or later (it gives npx)", scope: "machine" });
  }
  const reset = { kind: "edit", command: `Set the option ${DEBUGGER_OPTION} of the shark plugin to ${tested}, or remove it`, scope: "user settings" };
  if (!isExact(active)) return item("debugger", name, "warn", `the option ${DEBUGGER_OPTION} is ${JSON.stringify(active)}, not an exact version: a start can then download and run code that nobody checked`, reset);
  const pkg = debuggerPackage(active);
  if (!runServer(active, ["--help"], { root, env }).ok) {
    return item("debugger", name, "warn", `${pkg} is not installed: the first session downloads it (needs the network)`, { kind: "install", command: firstStart(active), scope: "user npm cache" });
  }
  return active === tested
    ? item("debugger", name, "ok", `${pkg} is installed`)
    : item("debugger", name, "warn", `${pkg} is installed, from the option ${DEBUGGER_OPTION}; shark is tested with ${tested}`, reset);
}

/** The report of the server about CodeLLDB, its debug adapter for Rust, C and C++; null when it gives none. */
function codelldbReport(version, place) {
  if (!isExact(version)) return null;
  try {
    return JSON.parse(runServer(version, ["doctor", "rust", "cpp", "--json"], place).out).languages;
  } catch {
    return null;
  }
}

/** The npx folder of this server version, or null: `<npm cache>/_npx/<16 hex digits>`, whose package.json names the package. */
function npxFolder(version, env) {
  const cache = env.npm_config_cache ?? run("npm", ["config", "get", "cache"], { cwd: PLUGIN_ROOT, env }).out;
  const all = join(cache, "_npx");
  if (!existsSync(all)) return null;
  const names = readdirSync(all).filter((name) => /^[0-9a-f]{16}$/.test(name));
  const found = names.find((name) => readJson(join(all, name, "package.json"))?._npx?.packages?.includes(debuggerPackage(version)));
  return found ? join(all, found) : null;
}

/** The npx folder that lacks the CodeLLDB package of this platform, and that package; null when nothing is left out. */
function leftOutCodelldb(version, env) {
  const folder = npxFolder(version, env);
  if (!folder) return null;
  const name = `@debugmcp/codelldb-${process.platform}-${process.arch}`;
  const modules = join(folder, "node_modules");
  const optional = readJson(join(modules, "@debugmcp/mcp-debugger/package.json"))?.optionalDependencies ?? {};
  return name in optional && !existsSync(join(modules, name)) ? { folder, name } : null;
}

function codelldbMissing(name, version, reason, env) {
  const left = leftOutCodelldb(version, env);
  if (left) {
    return item("debugger", name, "missing", `npx installed the server without ${left.name}, and it does not repair this itself. Restart the sessions that use the debugger after the fix`, {
      kind: "install", command: `rm -rf "${left.folder}" && ${firstStart(version)}`, scope: "user npm cache",
    });
  }
  return item("debugger", name, "missing", reason, {
    kind: "install", command: `Install ${debuggerPackage(version)} with its optional packages (no --omit=optional), or set CODELLDB_PATH to a CodeLLDB adapter`, scope: "machine",
  });
}

function codelldbAdapter(lang, { root, env, versions, reports }) {
  const name = `${lang}: CodeLLDB`;
  reports.codelldb ??= { languages: codelldbReport(versions.active, { root, env }) };
  const found = reports.codelldb.languages?.find((l) => l.language === (lang === "c" ? "cpp" : lang));
  if (!found) return item("debugger", name, "warn", `not checked: mcp-debugger ${versions.active} gave no report about its adapters`);
  if (found.backend) return item("debugger", name, found.verdict === "ok" ? "ok" : "warn", [`${found.backend.label} ${found.backend.version}, from the server`, ...(found.errors ?? [])].join("; "));
  return codelldbMissing(name, versions.active, found.errors?.join("; ") || "the server found no CodeLLDB", env);
}

function checkServerLogIgnored(root) {
  const ignored = run("git", ["check-ignore", "-q", ".claude/mcp-debugger.log"], { cwd: root });
  return ignored.ok
    ? item("debugger", "server log ignored", "ok", ".claude/mcp-debugger.log is in .gitignore")
    : item("debugger", "server log ignored", "missing", "git does not ignore .claude/mcp-debugger.log", { kind: "edit", command: "Add `.claude/mcp-debugger.log` to .gitignore", scope: "project" });
}

/**
 * This machine's files (.shark/local/: the local rows and budgets) are never committed: git must ignore the folder.
 * The rest of .shark/ (rules, baseline) is shared and committed. Only a real leak is "missing" (a file in
 * .shark/local/ that git would commit), so an update never turns a working project's doctor run red; with no such
 * folder yet, the missing line is a warn. Outside a git repository there is nothing to commit.
 */
export function checkLocalFiles(root) {
  const name = "local files ignored";
  const fix = { kind: "edit", command: "Add `.shark/local/` to .gitignore", scope: "project" };
  if (!run("git", ["rev-parse", "--git-dir"], { cwd: root }).ok) return item("guards", name, "ok", "not a git repository: nothing to commit");
  const ignored = run("git", ["check-ignore", "-q", ".shark/local/AGENTS.md"], { cwd: root }).ok;
  if (!ignored && existsSync(join(root, ".shark", "local"))) return item("guards", name, "missing", "git would commit .shark/local/, the folder of this machine's rows", fix);
  if (!ignored) return item("guards", name, "warn", "git does not ignore .shark/local/ yet (no local file there now)", fix);
  const old = LOCAL_FILES.slice(1).find((f) => existsSync(join(root, f)));
  return old
    ? item("guards", name, "warn", `.shark/local/ is ignored; move ${old} to .shark/local/AGENTS.md (the older name still works)`)
    : item("guards", name, "ok", ".shark/local/ is in .gitignore");
}

/**
 * The worktrees of Claude Code agents (.claude/worktrees/) are copies of the repository: git must ignore the folder.
 * Only a worktree that git would commit is "missing"; with no such folder yet, the missing line is a warn.
 */
export function checkWorktreesIgnored(root) {
  const name = "worktrees ignored";
  const fix = { kind: "edit", command: "Add `.claude/worktrees/` to .gitignore", scope: "project" };
  if (!run("git", ["rev-parse", "--git-dir"], { cwd: root }).ok) return item("guards", name, "ok", "not a git repository: nothing to commit");
  if (run("git", ["check-ignore", "-q", ".claude/worktrees/x"], { cwd: root }).ok) return item("guards", name, "ok", ".claude/worktrees/ is in .gitignore");
  return existsSync(join(root, ".claude", "worktrees"))
    ? item("guards", name, "missing", "git would commit .claude/worktrees/, the agent worktrees", fix)
    : item("guards", name, "warn", "git does not ignore .claude/worktrees/ yet (no worktree there now)", fix);
}

/** The project's interpreter, with the shark debugpy on PYTHONPATH (what the MCP server and debuggee.mjs give it). */
function pythonAdapter(_lang, { root, env, data }) {
  const py = projectPython(root);
  const r = run(py.cmd, ["-c", "import debugpy; print(debugpy.__version__); print(debugpy.__file__)"], { cwd: root, env: debugpyEnv(env, data) });
  const interp = py.venv ? `the project environment ${py.venv}/` : "python3 (no project virtual environment)";
  if (!r.ok) return item("debugger", "python: debugpy", "missing", r.missing ? `${py.cmd} not found` : `${interp} cannot import debugpy`, toolFix("debugpy", data));
  const [ver, file] = r.out.split("\n");
  const from = file?.startsWith(join(data, "debugpy")) ? "the shark tool folder" : "the project environment";
  return item("debugger", "python: debugpy", "ok", `debugpy ${versionOf(ver)} from ${from}, for ${interp}`);
}

function nodeAdapter(lang, { env }) {
  const name = `${lang}: node --inspect`;
  const fix = { kind: "install", command: "Install Node.js 20 or later", scope: "machine" };
  const r = run("node", ["--version"], { env });
  const v = versionOf(r.out);
  if (!r.ok) return item("debugger", name, "missing", "node not found", fix);
  if (cmpVersion(v, "18.0.0") < 0) return item("debugger", name, "warn", `node ${v}: the debugger needs 18 or later`, fix);
  const note = lang === "typescript" ? "; run TypeScript with source maps (the test runner, or tsx)" : "";
  return item("debugger", name, "ok", `node ${v} (the inspector is built in)${note}`);
}

function goAdapter(_lang, { env }) {
  const r = run("dlv", ["version"], { env });
  if (r.ok) return item("debugger", "go: delve", "ok", `dlv ${versionOf(r.out)}`);
  const go = which("go", env);
  return item("debugger", "go: delve", "missing", go ? "dlv not found" : "dlv not found, and the Go toolchain is not installed", {
    kind: "install",
    command: `${go ? "" : "Install Go, then: "}go install github.com/go-delve/delve/cmd/dlv@${PINS.delve}`,
    scope: "user (GOPATH/bin)",
  });
}

const unknownAdapter = (lang) => item("debugger", `${lang}: adapter`, "warn", "not checked by this script: see debug-rca references/launch-other.md", null);

/** One adapter check for each language that the script knows; the others get the "not checked" warning. */
const ADAPTERS = { python: pythonAdapter, javascript: nodeAdapter, typescript: nodeAdapter, go: goAdapter, rust: codelldbAdapter, c: codelldbAdapter, cpp: codelldbAdapter };

export function checkDebugger(root, langs, { env = process.env, data = dataDir(env) } = {}) {
  const versions = debuggerVersions(env, data);
  const ctx = { root, env, data, versions, reports: {} };
  return [
    checkMcpServer(ctx),
    checkServerLogIgnored(root),
    ...Object.keys(langs).map((lang) => (ADAPTERS[lang] ?? unknownAdapter)(lang, ctx)),
  ];
}

const HEALTH_SCRIPT = join(PLUGIN_ROOT, "skills/code-health/scripts/health.mjs");

function checkOpengrep(root, rowText, { tenv, data }) {
  const bin = /(^|\s)(\S*opengrep)(?=\s)/.exec(rowText)?.[2] ?? "opengrep";
  const r = run(bin, ["--version"], { cwd: root, env: tenv });
  const v = versionOf(r.out);
  const fix = toolFix("opengrep", data);
  if (!r.ok || !v) return item("code-health", "opengrep", "missing", `${bin} not found (install the signed release binary, never the PyPI package)`, fix);
  if (cmpVersion(v, PINS.opengrepMinSafe) < 0) return item("code-health", "opengrep", "fail", `opengrep ${v} has the 2026-11-10 security advisories; ${PINS.opengrepMinSafe} or later fixes them`, fix);
  if (v !== PINS.opengrep) return item("code-health", "opengrep", "warn", `opengrep ${v}; shark tested ${PINS.opengrep}`);
  return item("code-health", "opengrep", "ok", `opengrep ${v}`);
}

function checkLizard(root, { tenv, data }) {
  const r = run("lizard", ["--version"], { cwd: root, env: tenv });
  const v = versionOf(r.out);
  if (!r.ok || !v) return item("code-health", "lizard", "missing", "lizard not found", toolFix("lizard", data));
  if (v === PINS.lizard) return item("code-health", "lizard", "ok", `lizard ${v}`);
  return item("code-health", "lizard", "warn", `lizard ${v}; shark tested ${PINS.lizard}`);
}

/** The analyzer tools that the project needs: both before it has rows (init proposes them), else the ones that a row runs. */
function checkAnalyzers(root, project, ctx) {
  const rows = project.commands;
  const rowText = [...(rows["analyze:file"] ?? []), ...(rows["analyze:full"] ?? [])].join(" ");
  const opted = projectOptedIn(project);
  const wants = (tool) => !opted || new RegExp(`(^|[\\s/])${tool}(?=\\s|$)`).test(rowText);
  const items = [];
  if (wants("opengrep")) items.push(checkOpengrep(root, rowText, ctx));
  if (wants("lizard")) items.push(checkLizard(root, ctx));
  return items;
}

function checkRules(root, langs) {
  const items = [];
  const needed = [...new Set(Object.keys(langs).map((l) => STARTER_RULES[l]).filter(Boolean))];
  for (const file of needed) {
    if (existsSync(join(root, ".shark/rules", file))) {
      items.push(item("code-health", `rules: ${file}`, "ok", `.shark/rules/${file}`));
      continue;
    }
    const names = Object.keys(STARTER_RULES).filter((l) => STARTER_RULES[l] === file && langs[l]).join(" and ");
    items.push(item("code-health", `rules: ${file}`, "missing", `the starter rules for ${names} are not in .shark/rules/`, {
      kind: "copy", command: `node "${HEALTH_SCRIPT}" rules add`, scope: "project",
    }));
  }
  for (const lang of Object.keys(langs).filter((l) => !STARTER_RULES[l] && !SECURITY_TOOLS[l])) {
    items.push(item("code-health", `rules: ${lang}`, "warn", `no starter rules for ${lang}: Lizard still checks complexity; write security rules with references/rule-authoring.md`));
  }
  return items;
}

/** The two analyze rows: the key, the "missing" detail, and the row that the fix proposes. */
const ANALYZE_ROWS = [
  {
    key: "analyze:file",
    missing: (project) => `no analyze:file row in ${project.file ?? "AGENTS.md"} › Commands`,
    command: "| `analyze:file` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} {file}` and `lizard --csv {file}` | Under 2 s on one file. |",
  },
  {
    key: "analyze:full",
    missing: () => "no analyze:full row: `baseline record` and `sarif` need it",
    command: "| `analyze:full` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} .` and `lizard -Eduplicate --csv -x './.claude/worktrees/*' .` | The whole repository. |",
  },
];

/** A multi-repo workspace with no code of its own: each repository has its own analyzer rows, baseline and layer rules. */
const isWorkspace = (project, langs) => sectionOf(project.text, "Repositories") !== null && Object.keys(langs).length === 0;
const inEachRepository = (area, name) => item(area, name, "ok", "a workspace with no code: set in each repository");

function checkAnalyzeRows(project, langs) {
  return ANALYZE_ROWS.map(({ key, missing, command }) => {
    const row = project.commands[key];
    if (row) return item("code-health", `${key} row`, "ok", row.join(" and "));
    if (isWorkspace(project, langs)) return inEachRepository("code-health", `${key} row`);
    return item("code-health", `${key} row`, "missing", missing(project), { kind: "edit", command, scope: "project file" });
  });
}

/** One source file of the language for the smoke test: not a test file, not an empty package marker or a type stub. */
function smokeFile(files) {
  return files.find((f) => !/(^|\/)(test|tests|__tests__)\//.test(f) && !/(^|\/)__init__\.py$|\.d\.ts$/.test(f)) ?? files[0];
}

function runSmoke(project, file) {
  try {
    return cmdFile(project, file, { timeoutMs: 20000 });
  } catch (e) {
    return { code: 4, notVerified: [String(e.message ?? e)] };
  }
}

function smokeItem(project, lang, files) {
  const name = `smoke: ${lang}`;
  const file = smokeFile(files);
  const t0 = Date.now();
  const r = runSmoke(project, file);
  const ms = Date.now() - t0;
  if (r.code !== 0 && r.code !== 1) return item("code-health", name, "fail", `${file}: ${r.notVerified?.join("; ") || `exit ${r.code}`}`);
  const partial = r.notVerified?.filter((x) => x !== "base version not analyzed") ?? [];
  if (partial.length) return item("code-health", name, "fail", `${file}: not verified (${partial.join("; ")})`);
  return item("code-health", name, "ok", `${file} analyzed in ${ms} ms`);
}

function checkBaseline(root, project, langs) {
  if (existsSync(join(root, ".shark/health-baseline.json"))) return item("code-health", "baseline", "ok", ".shark/health-baseline.json");
  if (isWorkspace(project, langs)) return inEachRepository("code-health", "baseline");
  return item("code-health", "baseline", "missing", "no committed baseline: each session then compares with its start commit", {
    kind: "run", command: `node "${HEALTH_SCRIPT}" baseline record`, scope: "project (commit the file)",
  });
}

function hookReviewItem(project) {
  const mode = project.budgets["hook.review"];
  return item("code-health", "hook.review", "ok", `${mode}${mode === "on" ? " (the default: a review when the agent ends its work)" : ""}`);
}

// The install of each tested security analyzer (languages.mjs › SECURITY_TOOLS), pinned. Bandit goes through
// install-tools.sh with hashes (decision 794e). Gosec has no wheel: it stays go install, into the user's GOPATH/bin.
const SECURITY_INSTALL = {
  go: () => ({ command: `go install github.com/securego/gosec/v2/cmd/gosec@v${SECURITY_TOOLS.go.version}`, scope: "user (GOPATH/bin)" }),
  python: (data) => toolFix("bandit", data),
};

const securityInstall = (lang, data) => SECURITY_INSTALL[lang](data);

/** Whether a command starts a security analyzer that is not installed. */
function isNotInstalled(cmd, root, tenv) {
  const program = securityProgram(cmd);
  return program !== null && run(program, ["--version"], { cwd: root, env: tenv }).missing;
}

/**
 * The security check of each main language (languages.mjs): ok when an installed tool in the analyze:full row covers it;
 * else a warn with the tested analyzer to add, or with "not checked" when shark has tested none. Never missing: an update
 * never turns a working project's doctor run red. JS/TS rows come from the starter rules (checkRules). Before the project
 * has a row, a language with starter rules has no item: the rows and the rules that this run proposes cover it.
 */
function checkSecurityTools(root, files, project, { tenv, data }) {
  const cmds = project.commands["analyze:full"] ?? project.commands["analyze:file"] ?? [];
  const absent = cmds.filter((cmd) => isNotInstalled(cmd, root, tenv));
  const named = coveredLanguages(cmds, root);
  const covered = coveredLanguages(cmds.filter((cmd) => !absent.includes(cmd)), root);
  const hasOwnRules = (l) => l === "javascript" || cmds.length === 0;
  return mainLanguages(files).filter((l) => !(hasOwnRules(l) && STARTER_RULES[l])).map((lang) => {
    const name = `security: ${lang}`;
    if (covered.has("*") || covered.has(lang)) return item("code-health", name, "ok", `analyze:full covers ${lang}`);
    const tool = SECURITY_TOOLS[lang];
    if (named.has(lang)) {
      return item("code-health", name, "warn", `security not checked for ${lang}: ${tool.tool} is in analyze:full, but it is not installed`, {
        kind: "install", ...securityInstall(lang, data),
      });
    }
    if (!tool) {
      return item("code-health", name, "warn", `security not checked for ${lang}: shark has tested no analyzer for it (Lizard still checks complexity). Write opengrep rules with references/rule-authoring.md, or add a tool that writes SARIF to analyze:full`);
    }
    const rows = [`| \`analyze:full\` | \`${tool.full}\` |`, tool.file ? `| \`analyze:file\` | \`${tool.file}\` |` : null].filter(Boolean).join(" and ");
    const install = securityInstall(lang, data);
    return item("code-health", name, "warn", `security not checked for ${lang}: add ${tool.tool} (${tool.licence})${tool.file ? "" : "; it checks whole packages only, so the stop review does not cover " + lang}`, {
      kind: "edit", command: `Install into ${install.scope}: ${install.command}; only when that succeeds, add the command to the rows: ${rows}`, scope: "project",
    });
  });
}

const NODE_TEST = /\bnode\b[^|;&]*\s--test\b/;

/** The test commands of the gate and test rows, with `npm test` (and pnpm, yarn) read from package.json. */
function testCommands(root, commands) {
  const rows = Object.entries(commands).filter(([key]) => /^(gate|test)\b/.test(key)).flatMap(([key, cmds]) => cmds.map((cmd) => ({ key, cmd })));
  let script = null;
  try {
    script = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.test ?? null;
  } catch {
    // no package.json, or not JSON: no script
  }
  return rows.map((r) => (/^(npm|pnpm|yarn)(\s+run)?\s+test\b/.test(r.cmd) && script ? { ...r, cmd: script, where: "package.json scripts.test" } : { ...r, where: `the \`${r.key}\` row` }));
}

/**
 * Node's default test output prints its counts before the failure details, so a `| tail` cuts them and shark
 * records the run as not counted (D-20261129-29e5). The TAP reporter prints the counts last. Only a warn.
 */
export function checkTestSummary(root, commands) {
  const node = testCommands(root, commands).filter((t) => NODE_TEST.test(t.cmd));
  if (!node.length) return [];
  const bare = node.filter((t) => !/--test-reporter\b/.test(t.cmd));
  const name = "test summary";
  if (!bare.length) return [item("code-health", name, "ok", "the node --test commands choose a reporter")];
  return [item("code-health", name, "warn", "node --test prints its pass and fail counts mid-output on a failure: a `| tail` cuts them, and the tests row shows the run as not counted", {
    kind: "edit", command: `Add --test-reporter=tap to node --test in ${[...new Set(bare.map((t) => t.where))].join(" and ")}: TAP prints the counts last`, scope: "project",
  })];
}

export function checkCodeHealth(root, langs, { env = process.env, data = dataDir(env), smoke = true, files = [] } = {}) {
  const project = loadProject(root);
  const tools = { tenv: toolEnv(env, data), data };
  const smokeItems = smoke && project.commands["analyze:file"]
    ? Object.entries(langs).map(([lang, files]) => smokeItem(project, lang, files))
    : [];
  return [
    ...checkAnalyzers(root, project, tools),
    ...checkRules(root, langs),
    ...checkAnalyzeRows(project, langs),
    ...checkSecurityTools(root, files, project, tools),
    ...checkTestSummary(root, project.commands),
    ...smokeItems,
    checkBaseline(root, project, langs),
    hookReviewItem(project),
  ];
}

const ARCH_CONFIGS = [
  [/^\.importlinter$|^setup\.cfg$|^pyproject\.toml$/, /importlinter/, "import-linter", "lint-imports"],
  [/^\.dependency-cruiser\.(c?js|json|mjs)$/, null, "dependency-cruiser", "npx depcruise --output-type json ."],
  [/^\.golangci\.ya?ml$/, /depguard/, "golangci-lint depguard", "golangci-lint run --enable-only depguard --show-stats=false --output.sarif.path stdout ./..."],
];

/**
 * The shark-overdrive add-on (Claude Code only): Typst for its typeset reader, the fullscreen TUI and its settings.
 * Checked only when the add-on is there, and only ever `warn`: the portable kit never needs it.
 */
export function checkOverdrive({ env = process.env, data = dataDir(env), root = process.cwd(), overdrive = false, pluginRoot = PLUGIN_ROOT } = {}) {
  if (!overdrive && !isOverdriveInstalled(env, data)) return overdriveOffer(env, pluginRoot);
  return [checkTypst(env, data), checkFullscreen(root, env), checkOverdriveSettings(root, env)];
}

/**
 * The offer to install the add-on (D-20261130-df31): in Claude Code only, and only when shark came from a marketplace,
 * which then has the add-on too. An ok row: the add-on is optional.
 */
function overdriveOffer(env, pluginRoot) {
  const marketplace = /[\\/]plugins[\\/]cache[\\/]([\w.-]+)[\\/][^\\/]+[\\/][^\\/]+$/.exec(realpathSync(pluginRoot))?.[1];
  if (!env.CLAUDECODE || !marketplace) return [];
  return [item("overdrive", "shark-overdrive", "ok", "optional, not installed: a side pane, a document reader and diagrams in Claude Code", {
    kind: "install", command: `claude plugin install shark-overdrive@${marketplace}`, scope: "user plugins",
  })];
}

/** Whether the add-on is installed: in the plugin list, or with a data folder (only a plugin that uses one has it). */
function isOverdriveInstalled(env, data) {
  const listed = Object.keys(readJson(join(configDir(env), "plugins", "installed_plugins.json"))?.plugins ?? {});
  const parent = resolve(data, "..");
  return listed.some((n) => n.startsWith("shark-overdrive@")) || (existsSync(parent) && readdirSync(parent).some((n) => n.startsWith("shark-overdrive")));
}

function checkTypst(env, data) {
  const r = run("typst", ["--version"], { env: toolEnv(env, data) });
  const v = versionOf(r.out);
  if (!r.ok || !v) return item("overdrive", "typst", "warn", "typst not found: the shark-overdrive reader draws documents as text", toolFix("typst", data));
  return item("overdrive", "typst", v === PINS.typst ? "ok" : "warn", v === PINS.typst ? `typst ${v}` : `typst ${v}; shark tested ${PINS.typst}`);
}

/** The JSON of a file, or null (no file, not JSON). */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The settings files of Claude Code that shark reads, highest priority first: [the name to show, the JSON or null]. */
const settingsFiles = (root, env) => [
  [".claude/settings.local.json", readJson(join(root, ".claude", "settings.local.json"))],
  [".claude/settings.json", readJson(join(root, ".claude", "settings.json"))],
  ["the user settings", readJson(join(configDir(env), "settings.json"))],
];

/** The reason why this environment keeps the classic renderer, or null. */
function classicReason(env) {
  if (env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN) return "CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN";
  return env.CLAUDE_CODE_NO_FLICKER === "0" ? "CLAUDE_CODE_NO_FLICKER=0" : null;
}

/**
 * The fullscreen TUI (flicker-free mode, `"tui": "fullscreen"`, a research preview of Claude Code): the shark-overdrive
 * side pane and reader are drawn for it. Only ever a warn: the classic renderer still works. init writes it to this project's
 * .claude/settings.local.json after the user says yes (`/tui fullscreen` sets it for every project).
 */
function checkFullscreen(root, env) {
  const name = "fullscreen TUI";
  const classic = classicReason(env);
  if (classic) return item("overdrive", name, "warn", `${classic} forces the classic renderer: the side pane draws, but scrolling and the dock work best in fullscreen`);
  const [file, settings] = settingsFiles(root, env).find(([, json]) => json?.tui) ?? [];
  if (env.CLAUDE_CODE_NO_FLICKER === "1" || settings?.tui === "fullscreen") return item("overdrive", name, "ok", "the fullscreen TUI (flicker-free mode) is on");
  const now = file ? `${file} sets "tui": "${settings.tui}"` : "no tui setting, so Claude Code chooses the renderer";
  return item("overdrive", name, "warn", `${now}: the side pane and the reader are made for the fullscreen TUI (flicker-free mode, a research preview; iTerm2 tmux -CC also needs CLAUDE_CODE_NO_FLICKER=1)`, {
    kind: "edit", command: 'Add "tui": "fullscreen" to .claude/settings.local.json (this project, this machine), or run /tui fullscreen; /tui default undoes it', scope: "project",
  });
}

/** The options of the add-on: Claude Code reads them from the user settings only (D-20261130-cd90). */
function checkOverdriveSettings(root, env) {
  const name = "overdrive settings";
  const all = settingsFiles(root, env).map(([file, json]) => [file, json?.pluginConfigs?.["shark-overdrive"]?.options]);
  const ignored = all.slice(0, -1).filter(([, options]) => options).map(([file]) => file);
  if (ignored.length) {
    return item("overdrive", name, "warn", `${ignored.join(" and ")} has shark-overdrive options, and they have no effect: Claude Code reads them from the user settings only`, {
      kind: "edit", command: "Set them with /shark-settings, then remove pluginConfigs.shark-overdrive from that file", scope: "user settings and project",
    });
  }
  const opens = all.at(-1)[1]?.panesOnStartup === true;
  return item("overdrive", name, "ok", opens ? "the board opens at start (fullscreen, 144 columns or more)" : "the board does not open at start: /shark-pane opens it, /shark-settings changes that");
}

function checkSecretsSection(text, root) {
  const name = "deny-secrets lists";
  const secrets = sectionOf(text, "Secrets");
  const { source } = readSecretsPolicy(root);
  if (!secrets || !source.endsWith("## Secrets")) return item("guards", name, "missing", `no list in ## Secrets: the deny-secrets hook uses ${source}`, { kind: "edit", command: "Add ## Secrets (init step 3)", scope: "project file" });
  if (/<\.env, \.env\.\*/.test(secrets)) return item("guards", name, "missing", "## Secrets still has the template placeholders", { kind: "edit", command: "Fill the two lists in ## Secrets", scope: "project file" });
  return item("guards", name, "ok", "## Secrets is filled");
}

function checkInvariantsSection(text) {
  const inv = sectionOf(text, "Invariants");
  const real = inv?.split("\n").some((l) => /^\|\s*\d+\s*\|/.test(l) && !/`<rule>`/.test(l));
  return real
    ? item("guards", "invariants", "ok", "## Invariants has rules: shark:invariant-guard checks them")
    : item("guards", "invariants", "warn", "## Invariants has no rule: shark:invariant-guard has nothing to check");
}

/** True when the config file needs no content test, or its content passes it (a file that cannot be read fails). */
function archConfigMatches(root, file, content) {
  if (!content) return true;
  try {
    return content.test(readFileSync(join(root, file), "utf8"));
  } catch {
    return false;
  }
}

/** The first architecture tool whose config file is in the project. */
function findArchConfig(root, files) {
  for (const [re, content, tool, cmd] of ARCH_CONFIGS) {
    const f = files.find((x) => re.test(x));
    if (f && archConfigMatches(root, f, content)) return { f, tool, cmd };
  }
  return null;
}

function checkArchRow(root, files, project) {
  const row = project.commands["arch:check"];
  if (row) return item("guards", "arch:check row", "ok", row.join(" and "));
  if (isWorkspace(project, detectLanguages(files))) return inEachRepository("guards", "arch:check row");
  const found = findArchConfig(root, files);
  if (!found) return item("guards", "arch:check row", "warn", "no architecture tool found: the layer rules are checked only by review");
  return item("guards", "arch:check row", "missing", `${found.f} configures ${found.tool}, but there is no arch:check row`, { kind: "edit", command: `| \`arch:check\` | \`${found.cmd}\` | |`, scope: "project file" });
}

export function checkGuards(root, files) {
  const project = loadProject(root);
  return [
    checkSecretsSection(project.text, project.root),
    checkInvariantsSection(project.text),
    checkArchRow(root, files, project),
    checkLocalFiles(root),
    checkWorktreesIgnored(root),
    item("guards", "plugin hooks", "ok", "deny-secrets, wide-commits and health-review load with the plugin (see /hooks)"),
  ];
}

export function doctor(root, opts = {}) {
  const env = opts.env ?? process.env;
  const o = { ...opts, env, data: opts.data ?? dataDir(env) };
  const files = listFiles(root);
  const langs = detectLanguages(files);
  const checks = needPython310([...checkDebugger(root, langs, o), ...checkCodeHealth(root, langs, { ...o, files })], env, o.data);
  // install-tools.sh needs python3 with venv only for Lizard, debugpy and bandit.
  const needVenv = checks.filter((i) => i.fix?.command.includes("install-tools.sh") && / (lizard|debugpy|bandit)(;|$)/.test(i.fix.command));
  const lacking = needVenv.every((i) => i.status === "warn") ? "warn" : "missing";
  const items = [...(needVenv.length ? [checkPythonVenv(env, lacking)] : []), ...checks, ...checkOverdrive({ ...o, root }), ...checkGuards(root, files)];
  const count = (s) => items.filter((i) => i.status === s).length;
  return {
    root,
    toolFolder: o.data,
    languages: Object.fromEntries(Object.entries(langs).map(([l, f]) => [l, f.length])),
    items,
    summary: { ok: count("ok"), warn: count("warn"), missing: count("missing"), fail: count("fail") },
  };
}

export function format(report) {
  const langs = Object.entries(report.languages).map(([l, n]) => `${l} (${n})`).join(", ") || "none found";
  const lines = [`shark doctor: ${report.root}`, `Languages: ${langs}`, `Tool folder: ${report.toolFolder}`, "", "| Status | Area | Item | Detail | Fix |", "| --- | --- | --- | --- | --- |"];
  for (const i of report.items) {
    const fix = i.fix ? `${i.fix.command.replace(/\|/g, "\\|")} (${i.fix.scope})` : "";
    lines.push(`| ${i.status} | ${i.area} | ${i.item} | ${i.detail.replace(/\|/g, "\\|")} | ${fix} |`);
  }
  const s = report.summary;
  lines.push("", `${s.ok} ok, ${s.warn} warn, ${s.missing} missing, ${s.fail} failed.`);
  return lines.join("\n");
}

export function main(argv, cwd = process.cwd()) {
  const args = [...argv];
  const json = args.includes("--json");
  const smoke = !args.includes("--no-smoke");
  const i = args.indexOf("--root");
  const overdrive = args.includes("--overdrive");
  const bad = args.filter((a, k) => !["--json", "--no-smoke", "--overdrive", "--root"].includes(a) && !(i !== -1 && k === i + 1));
  if (bad.length) return { code: 2, text: `doctor: unknown option ${bad[0]}. Usage: doctor.mjs [--json] [--no-smoke] [--overdrive] [--root <dir>]` };
  const root = realpathSync(i !== -1 ? resolve(cwd, args[i + 1]) : cwd);
  const top = run("git", ["rev-parse", "--show-toplevel"], { cwd: root });
  const report = doctor(top.ok ? top.out : root, { smoke, overdrive });
  const code = report.summary.missing || report.summary.fail ? 1 : 0;
  return { code, text: json ? JSON.stringify(report, null, 2) : format(report) };
}

if (isMain(import.meta.url)) {
  const r = main(process.argv.slice(2));
  process.stdout.write(`${r.text}\n`);
  process.exit(r.code);
}
