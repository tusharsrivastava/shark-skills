import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkLocalFiles, checkOverdrive, checkWorktreesIgnored, checkTestSummary, cmpVersion, detectLanguages, doctor, format, main, PINS, versionOf } from "./doctor.mjs";
import { SECURITY_TOOLS } from "../../code-health/scripts/health.mjs";
import { dataDir, debugpyEnv, recordDataDir, toolEnv } from "../../code-health/scripts/toolenv.mjs";

const TD = fileURLToPath(new URL("../../code-health/scripts/testdata/", import.meta.url));
const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "doctor-"));
  dirs.push(d);
  return d;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/**
 * A PATH with only the stub tools, links to git and sh, and the folder of node. Not /usr/bin: a CI runner has Go,
 * Python and other tools there, and the tests must not depend on them.
 */
function bin(tools, { links = [], data = tmp() } = {}) {
  const d = tmp();
  for (const name of ["git", "sh", ...links]) symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), join(d, name));
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(d, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(d, name), 0o755);
  }
  return { ...process.env, PATH: [d, dirname(process.execPath)].join(":"), CLAUDE_PLUGIN_DATA: data, PYTHONPATH: "" };
}

function repo(files) {
  const dir = tmp();
  write(dir, files);
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base");
  return dir;
}

const AGENTS = (rows) => `# AGENTS.md\n\n## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n${rows}\n\n## Secrets\n\n- Never read or write: \`.env\`.\n\n## Invariants\n\n| # | Invariant | Check |\n| --- | --- | --- |\n| 1 | Money is integer cents | review |\n`;
const byItem = (r, name) => r.items.find((i) => i.item === name);

const TESTED = JSON.parse(readFileSync(new URL("../../../.claude-plugin/plugin.json", import.meta.url), "utf8")).userConfig?.mcpDebuggerVersion.default;

describe("a multi-repo workspace", () => {
  const WORKSPACE = "# AGENTS.md\n\n## Repositories\n\n| Name | Path | Remote | Role |\n| --- | --- | --- | --- |\n| api | `api` | none | Backend |\n";
  const ROWS = ["analyze:file row", "analyze:full row", "baseline", "arch:check row"];
  const rows = (files) => {
    const r = doctor(repo(files), { env: bin({}) });
    return ROWS.map((name) => byItem(r, name));
  };
  test("with no code of its own: the rows that belong to each repository are ok", () => {
    for (const row of rows({ "AGENTS.md": WORKSPACE, "docs/spec.md": "x\n" })) {
      assert.equal(row.status, "ok", row.item);
      assert.match(row.detail, /set in each repository/, row.item);
      assert.equal(row.fix, undefined, row.item);
    }
  });
  test("with code of its own: the same rows as a repository", () => {
    assert.deepEqual(rows({ "AGENTS.md": WORKSPACE, "tool.py": "x = 1\n" }).map((r) => r.status), ["missing", "missing", "missing", "warn"]);
  });
  test("a repository with no code yet is not a workspace", () => {
    assert.deepEqual(rows({ "AGENTS.md": "# AGENTS.md\n" }).map((r) => r.status), ["missing", "missing", "missing", "warn"]);
  });
  test("a row that the workspace has is shown as it is", () => {
    const row = rows({ "AGENTS.md": `${WORKSPACE}\n## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`arch:check\` | \`true\` | |\n` }).at(-1);
    assert.equal(row.detail, "true");
  });
});

describe("the mcp-debugger version", () => {
  /** The server row and the npx calls, with the options of the user settings and a stub npx. */
  const server = (options, { npx = "exit 0", key = "shark@shark-skills", files = { "a.md": "x\n" }, npmCache = tmp() } = {}) => {
    const config = tmp();
    const calls = join(config, "calls");
    write(config, { "settings.json": JSON.stringify({ pluginConfigs: options ? { [key]: { options } } : {} }) });
    const env = { ...bin({ npx: `echo "$@" >> "${calls}"\n${npx}` }, { links: ["dirname"], data: join(config, "plugins/data/shark-shark-skills") }), CLAUDE_CONFIG_DIR: config, npm_config_cache: npmCache };
    const result = doctor(repo(files), { env });
    const ran = (() => {
      try {
        return readFileSync(calls, "utf8");
      } catch {
        return "";
      }
    })();
    return { row: byItem(result, "mcp-debugger server"), ran, result };
  };

  test("no option: the tested version", () => {
    const { row, ran } = server(null);
    assert.equal(row.status, "ok");
    assert.match(ran, new RegExp(`@debugmcp/mcp-debugger@${TESTED} .*mcp-debugger --help`));
  });
  test("another exact version of the user: a warning that names both versions, and that version is checked", () => {
    const { row, ran } = server({ mcpDebuggerVersion: "0.25.1" });
    assert.equal(row.status, "warn");
    assert.match(row.detail, /0\.25\.1.*tested/);
    assert.ok(row.detail.includes(TESTED));
    assert.match(ran, /mcp-debugger@0\.25\.1 .*mcp-debugger --help/);
  });
  test("the tested version as the option is ok", () => {
    assert.equal(server({ mcpDebuggerVersion: TESTED }).row.status, "ok");
  });
  test("a value that is no exact version: a warning, and npx never gets it", () => {
    for (const value of ["latest", "^0.27.2", "npm:other@1.0.0", "", 27]) {
      const { row, ran } = server({ mcpDebuggerVersion: value });
      assert.equal(row.status, "warn", String(value));
      assert.match(row.detail, /not an exact version/, String(value));
      assert.equal(ran, "", String(value));
    }
  });
  test("the option of another installation of shark does not count", () => {
    assert.equal(server({ mcpDebuggerVersion: "0.25.1" }, { key: "shark@inline" }).row.status, "ok");
  });

  test("the check never lets npx install the server: an offline install leaves out CodeLLDB for good", () => {
    const { ran } = server(null, { files: { "src/main.rs": "fn main() {}\n" } });
    const calls = ran.trim().split("\n");
    assert.ok(calls.length >= 2);
    for (const call of calls) assert.match(call, /^--offline --no /);
  });
  test("a server that is not installed: the fix is its first online start, never npm cache add", () => {
    const { row } = server(null, { npx: "exit 1" });
    assert.equal(row.status, "warn");
    assert.match(row.detail, /not installed/);
    assert.match(row.fix.command, new RegExp(`^sh ".*/debugger-server\\.sh" ${TESTED} --help$`));
  });

  const PLATFORM = `codelldb-${process.platform}-${process.arch}`;
  /** An npm cache whose npx folder has the server; its CodeLLDB packages are `installed`, and the server names `optional`. */
  const npmCache = ({ installed = [], optional = [PLATFORM], version = TESTED } = {}) => {
    const cache = tmp();
    const folder = join(cache, "_npx/0123456789abcdef");
    write(folder, {
      "package.json": JSON.stringify({ _npx: { packages: [`@debugmcp/mcp-debugger@${version}`] } }),
      "node_modules/@debugmcp/mcp-debugger/package.json": JSON.stringify({ optionalDependencies: Object.fromEntries(optional.map((n) => [`@debugmcp/${n}`, "1.12.3"])) }),
      ...Object.fromEntries(installed.map((n) => [`node_modules/@debugmcp/${n}/package.json`, "{}"])),
    });
    return { cache, folder };
  };
  const brokenRust = (cache) => byItem(server(null, { files: { "src/main.rs": "fn main() {}\n" }, npx: report("broken", ["CodeLLDB not found"]), npmCache: cache }).result, "rust: CodeLLDB");

  const report = (verdict, errors = []) => `case "$*" in *doctor*) echo '${JSON.stringify({ languages: [{ language: "rust", verdict, errors, backend: verdict === "ok" ? { label: "CodeLLDB", version: "1.12.3" } : undefined }] })}';; esac`;
  const rust = { files: { "src/main.rs": "fn main() {}\n" } };
  const rustRow = (npx, options = null) => byItem(server(options, { ...rust, npx }).result, "rust: CodeLLDB");
  test("rust: the adapter that the server finds is ok, with its version", () => {
    const row = rustRow(report("ok"));
    assert.equal(row.status, "ok");
    assert.match(row.detail, /CodeLLDB 1\.12\.3/);
  });
  test("rust: no adapter is missing, with the reason of the server and a fix", () => {
    const row = rustRow(`${report("broken", ["CodeLLDB not found. It normally ships"])}`);
    assert.equal(row.status, "missing");
    assert.match(row.detail, /CodeLLDB not found/);
    assert.ok(row.fix.command);
  });
  test("rust: npx left out the CodeLLDB package: the fix replaces that one npx folder", () => {
    const { cache, folder } = npmCache();
    const row = brokenRust(cache);
    assert.equal(row.status, "missing");
    assert.match(row.detail, new RegExp(`without @debugmcp/${PLATFORM}`));
    assert.ok(row.fix.command.startsWith(`rm -rf "${folder}" && sh "`), row.fix.command);
  });
  test("rust: no folder is removed when it is complete, when it has another version, or when the platform has no package", () => {
    for (const options of [{ installed: [PLATFORM] }, { version: "0.1.0" }, { optional: ["codelldb-other-cpu"] }]) {
      assert.doesNotMatch(brokenRust(npmCache(options).cache).fix.command, /rm -rf/, JSON.stringify(options));
    }
  });
  test("rust: a server without its own check, or one that is not in the cache, gives a warning and never ok", () => {
    assert.equal(rustRow('case "$*" in *doctor*) echo "too many arguments" >&2; exit 1;; esac').status, "warn");
    assert.equal(rustRow("exit 1").status, "warn");
  });
  test("c and cpp use the same adapter", () => {
    const { result } = server(null, { files: { "a.c": "int main(){}\n", "b.cpp": "int f(){}\n" }, npx: report("ok").replace('"rust"', '"cpp"') });
    assert.deepEqual(["c: CodeLLDB", "cpp: CodeLLDB"].map((n) => byItem(result, n)?.status), ["ok", "ok"]);
  });
});

describe("versions", () => {
  test("reads and compares versions", () => {
    assert.equal(versionOf("Opengrep v1.33.1"), "1.33.1");
    assert.equal(versionOf("lizard 1.25.0"), "1.25.0");
    assert.equal(cmpVersion("1.30.1", PINS.opengrepMinSafe), -1);
    assert.equal(cmpVersion("1.33.1", "1.33.1"), 0);
  });
});

describe("languages", () => {
  test("counts each language and skips vendored and test-data folders", () => {
    const l = detectLanguages(["a.py", "b/c.py", "web/x.ts", "node_modules/z.js", "svc/main.go", "x/testdata/y.py"]);
    assert.deepEqual(Object.keys(l), ["python", "typescript", "go"]);
    assert.equal(l.python.length, 2);
  });
});

// Doctor said "filled" for a section without a list, while the guard used its default list (audit of 2026-11-30).
describe("the secrets lists", () => {
  const secrets = (body) => byItem(doctor(repo({ "AGENTS.md": `# A\n\n## Secrets\n\n${body}\n` }), { env: bin({}), smoke: false }), "deny-secrets lists");
  test("doctor asks the guard's own reader: a section without a list is missing, and names the list in use", () => {
    const item = secrets("See the wiki.");
    assert.equal(item.status, "missing");
    assert.match(item.detail, /the deny-secrets hook uses the shark default list/);
    assert.equal(secrets("- Never read or write: `a.cert`.").status, "ok");
  });
});

describe("a project with no tools and no setup", () => {
  const dir = repo({ "app.py": "x = 1\n", "web/f.ts": "export const a = 1;\n", "svc/main.go": "package main\n" });
  const env = bin({});
  const r = doctor(dir, { env, smoke: true });
  test("each missing tool has a pinned install command", () => {
    const data = env.CLAUDE_PLUGIN_DATA;
    for (const [name, tool] of [["opengrep", "opengrep"], ["lizard", "lizard"], ["python: debugpy", "debugpy"]]) {
      assert.equal(byItem(r, name).fix.command.split("install-tools.sh\" ")[1], `--dir "${data}" ${tool}`, name);
      assert.equal(byItem(r, name).fix.scope, "shark tool folder");
    }
    assert.equal(r.toolFolder, data);
    assert.equal(byItem(r, "python3 venv").status, "missing", "no python3 on this PATH");
    assert.match(byItem(r, "python3 venv").fix.command, /python3-venv/);
    const go = byItem(r, "go: delve");
    assert.equal(go.status, "missing");
    assert.match(go.detail, /Go toolchain is not installed/);
    assert.match(go.fix.command, new RegExp(`go install github\\.com/go-delve/delve/cmd/dlv@${PINS.delve}`));
  });
  test("rows, rules and baseline are missing, and the exit code is 1", () => {
    assert.equal(byItem(r, "analyze:file row").status, "missing");
    assert.equal(byItem(r, "rules: sec-python.yaml").status, "missing");
    assert.match(byItem(r, "rules: sec-python.yaml").fix.command, /health\.mjs" rules add$/);
    assert.equal(byItem(r, "rules: sec-javascript.yaml").status, "missing");
    // T-20261204-1687: Go has starter rules; one Go file is not a main language (languages.mjs), so no security item.
    assert.equal(byItem(r, "rules: sec-go.yaml").status, "missing");
    assert.equal(byItem(r, "security: go"), undefined);
    assert.equal(byItem(r, "baseline").status, "missing");
    assert.equal(byItem(r, "deny-secrets lists").status, "missing");
    assert.ok(!r.items.some((i) => i.item.startsWith("smoke:")), "no smoke check without an analyze:file row");
    assert.equal(main(["--root", dir, "--no-smoke"]).code, 1);
  });
  test("the text report is a Markdown table", () => {
    assert.match(format(r), /^\| missing \| debugger \| go: delve \|/m);
  });
});

describe("a project that is set up", () => {
  const row = `| \`analyze:file\` | \`node ${TD}fake-sast.mjs {file}\` and \`node ${TD}fake-lizard.mjs {file}\` | |\n| \`analyze:full\` | \`node ${TD}fake-sast.mjs .\` and \`node ${TD}fake-lizard.mjs .\` | |\n| \`arch:check\` | \`true\` | |`;
  const dir = repo({
    "app.py": "def f(x):\n    return x\n", "AGENTS.md": AGENTS(row), ".gitignore": ".claude/mcp-debugger.log\n.claude/worktrees/\n.shark/local/\n",
    ".shark/rules/sec-python.yaml": "rules: []\n", ".shark/health-baseline.json": "{\"version\":1,\"files\":{}}\n",
  });
  const venv = join(dir, ".venv/bin");
  mkdirSync(venv, { recursive: true });
  writeFileSync(join(venv, "python"), "#!/bin/sh\necho 1.8.22\n");
  chmodSync(join(venv, "python"), 0o755);
  const env = bin({ opengrep: "echo 1.33.1", lizard: "echo 1.25.0", npx: "exit 0" });
  const r = doctor(dir, { env, smoke: true });
  test("every item is ok, the smoke check ran, and the exit code is 0", () => {
    const bad = r.items.filter((i) => i.status === "missing" || i.status === "fail");
    assert.deepEqual(bad, []);
    assert.match(byItem(r, "python: debugpy").detail, /\.venv\//);
    assert.match(byItem(r, "smoke: python").detail, /app\.py analyzed in \d+ ms/);
    assert.equal(byItem(r, "arch:check row").status, "ok");
  });
  test("analyzer rows with other tools do not ask for opengrep or lizard", () => {
    assert.equal(byItem(r, "opengrep"), undefined);
    assert.equal(byItem(r, "lizard"), undefined);
  });
});

describe("unsafe or broken tools", () => {
  test("an opengrep before the fixed version fails", () => {
    const dir = repo({ "app.py": "x = 1\n" });
    const r = doctor(dir, { env: bin({ opengrep: "echo 1.29.0" }), smoke: false });
    assert.equal(byItem(r, "opengrep").status, "fail");
    assert.match(byItem(r, "opengrep").detail, /advisories/);
  });
  test("an analyzer row whose tool is missing fails the smoke check", () => {
    const dir = repo({ "app.py": "x = 1\n", "AGENTS.md": AGENTS("| `analyze:file` | `no-such-tool-xyz {file}` | |") });
    const r = doctor(dir, { env: bin({}), smoke: true });
    assert.equal(byItem(r, "smoke: python").status, "fail");
    assert.match(byItem(r, "smoke: python").detail, /no-such-tool-xyz/);
  });
  test("an import-linter config with no arch:check row is reported with the row to add", () => {
    const dir = repo({ "app.py": "x = 1\n", ".importlinter": "[importlinter]\nroot_package = app\n" });
    const r = doctor(dir, { env: bin({}), smoke: false });
    assert.match(byItem(r, "arch:check row").fix.command, /lint-imports/);
  });
  test("a dependency-cruiser config gets a row that prints JSON, the output health.mjs reads", () => {
    const dir = repo({ "a.mjs": "export const a = 1\n", ".dependency-cruiser.cjs": "module.exports = { forbidden: [] }\n" });
    const r = doctor(dir, { env: bin({}), smoke: false });
    assert.match(byItem(r, "arch:check row").fix.command, /depcruise --output-type json \./);
  });

  // Seen 2026-11-29: the suggested golangci-lint row printed text, and health.mjs read only SARIF: the row always
  // failed. golangci-lint v2 prints SARIF to stdout with these flags; --show-stats=false keeps its summary out of it.
  test("a golangci-lint config with depguard gets a row that prints SARIF only", () => {
    const dir = repo({ "go.mod": "module x\n", ".golangci.yml": "linters:\n  settings:\n    depguard:\n      rules: {}\n" });
    const r = doctor(dir, { env: bin({}), smoke: false });
    assert.match(byItem(r, "arch:check row").fix.command, /golangci-lint run --enable-only depguard --show-stats=false --output\.sarif\.path stdout \.\/\.\.\./);
  });
});

describe("command line", () => {
  test("an unknown option is a usage error", () => {
    assert.equal(main(["--nope"]).code, 2);
  });
});

describe("the shark tool folder", () => {
  test("is CLAUDE_PLUGIN_DATA when Claude Code gives it", () => {
    assert.equal(dataDir({ CLAUDE_PLUGIN_DATA: "/d/x" }, "/any"), "/d/x");
  });
  test("is found from the install path of the plugin when the variable is not set", () => {
    assert.equal(dataDir({}, "/h/.claude/plugins/cache/shark-skills/shark/0.3.3"), "/h/.claude/plugins/data/shark-shark-skills");
  });
  test("is the folder whose record names the plugin root, when a session recorded it", () => {
    const home = tmp();
    const root = tmp();
    const data = join(home, ".claude/plugins/data/shark-shark-skills");
    assert.equal(recordDataDir({ CLAUDE_PLUGIN_DATA: data }, root), true);
    mkdirSync(join(home, ".claude/plugins/data/other-plugin"), { recursive: true });
    assert.equal(dataDir({ HOME: home }, root), data);
    assert.equal(dataDir({ HOME: home }, tmp()), join(home, ".claude/plugins/data/shark-local"), "another root has no record");
    assert.equal(recordDataDir({}, root), false, "no record without CLAUDE_PLUGIN_DATA");
  });
  // Seen 2026-11-30: a second copy of the kit (--plugin-dir) took over the one record of the shared data folder, and
  // the first copy then reported its installed tools as missing.
  test("two copies of the kit share one data folder: each keeps its own record", () => {
    const home = tmp();
    const [first, second] = [tmp(), tmp()];
    const data = join(home, ".claude/plugins/data/shark-inline");
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, first);
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, second);
    assert.equal(dataDir({ HOME: home }, first), data);
    assert.equal(dataDir({ HOME: home }, second), data);
  });
  // T-20261203-0c1e, seen 2026-12-03: the pane of one session read the kit of a later session; each session records its own kit.
  test("each session records its own kit, and a session record older than 7 days is removed", () => {
    const home = tmp();
    const [first, second] = [tmp(), tmp()];
    const data = join(home, ".claude/plugins/data/shark-inline");
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, first, "s-1");
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, second, "s/2");
    assert.equal(readFileSync(join(data, "sessions", "s-1"), "utf8"), `${realpathSync(first)}\n`);
    assert.equal(readFileSync(join(data, "sessions", "s-2"), "utf8"), `${realpathSync(second)}\n`);
    const old = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
    utimesSync(join(data, "sessions", "s-1"), old, old);
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, second, "s-3");
    assert.deepEqual(readdirSync(join(data, "sessions")).sort(), ["s-2", "s-3"]);
  });
  test("a record of an older kit version (one plugin-root file) is still read", () => {
    const home = tmp();
    const root = tmp();
    const data = join(home, ".claude/plugins/data/shark-inline");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "plugin-root"), `${realpathSync(root)}\n`);
    assert.equal(dataDir({ HOME: home }, root), data);
  });
  test("the record of a copy that is gone is removed at the next session start", () => {
    const home = tmp();
    const [gone, kept] = [tmp(), tmp()];
    const data = join(home, ".claude/plugins/data/shark-inline");
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, gone);
    rmSync(gone, { recursive: true });
    recordDataDir({ CLAUDE_PLUGIN_DATA: data }, kept);
    assert.equal(readdirSync(join(data, "plugin-roots")).length, 1);
  });
  test("is shark-local for a plugin loaded from a folder", () => {
    assert.equal(dataDir({ HOME: "/h" }, "/src/shark-skills"), "/h/.claude/plugins/data/shark-local");
    assert.equal(dataDir({ HOME: "/h", CLAUDE_CONFIG_DIR: "/c" }, "/src/shark-skills"), "/c/plugins/data/shark-local");
  });
  test("goes first on PATH only for the folders that exist, and keeps the rest of PATH", () => {
    const data = tmp();
    mkdirSync(join(data, "venv/bin"), { recursive: true });
    const env = toolEnv({ PATH: "/usr/bin:/bin" }, data);
    assert.equal(env.PATH, `${join(data, "venv/bin")}:/usr/bin:/bin`);
    assert.equal(toolEnv({ PATH: "/usr/bin" }, tmp()).PATH, "/usr/bin");
  });
  test("adds debugpy to PYTHONPATH only when it is installed", () => {
    const data = tmp();
    assert.equal(debugpyEnv({ PYTHONPATH: "/p" }, data).PYTHONPATH, "/p");
    mkdirSync(join(data, "debugpy/debugpy"), { recursive: true });
    assert.equal(debugpyEnv({ PYTHONPATH: "/p" }, data).PYTHONPATH, `${join(data, "debugpy")}:/p`);
  });

  const python3 = (() => {
    try {
      return execFileSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  })();
  test("the tools in the folder are found with no PATH setup, and debugpy works for the project python3", { skip: !python3 && "no python3" }, () => {
    const data = tmp();
    write(data, {
      "bin/opengrep": "#!/bin/sh\necho 1.33.1\n",
      "venv/bin/lizard": "#!/bin/sh\necho 1.25.0\n",
      "debugpy/debugpy/__init__.py": "__version__ = '1.8.22'\n",
    });
    chmodSync(join(data, "bin/opengrep"), 0o755);
    chmodSync(join(data, "venv/bin/lizard"), 0o755);
    const dir = repo({ "app.py": "x = 1\n" });
    const r = doctor(dir, { env: bin({}, { links: ["python3"], data }), smoke: false });
    assert.equal(byItem(r, "opengrep").status, "ok");
    assert.equal(byItem(r, "lizard").status, "ok");
    assert.equal(byItem(r, "python: debugpy").status, "ok");
    assert.match(byItem(r, "python: debugpy").detail, /^debugpy 1\.8\.22 from the shark tool folder, for python3/);
    assert.equal(byItem(r, "python3 venv"), undefined, "nothing to install, so no python3 check");
  });
});

describe("install-tools.sh", () => {
  const script = fileURLToPath(new URL("./install-tools.sh", import.meta.url));
  const status = (...args) => {
    try {
      execFileSync("sh", [script, ...args], { stdio: "pipe" });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  test("refuses a call with no folder, no tool, or an unknown tool, and installs nothing", () => {
    const data = tmp();
    assert.equal(status("lizard"), 2);
    assert.equal(status("--dir", data), 2);
    assert.equal(status("--dir", data, "pipx"), 2);
    assert.deepEqual(readdirSync(data), []);
  });
  test("pins each Python package with a hash", () => {
    for (const f of ["lizard.txt", "debugpy.txt", "bandit.txt"]) {
      const reqs = readFileSync(new URL(`./requirements/${f}`, import.meta.url), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
      assert.ok(reqs.length > 0);
      for (const r of reqs) assert.match(r, /^[\w.-]+==[\d.]+( --hash=sha256:[0-9a-f]{64})+$/, r);
    }
    assert.match(readFileSync(new URL("./requirements/lizard.txt", import.meta.url), "utf8"), new RegExp(`^lizard==${PINS.lizard.replace(/\./g, "\\.")} `, "m"));
    assert.match(readFileSync(new URL("./requirements/bandit.txt", import.meta.url), "utf8"), new RegExp(`^bandit==${SECURITY_TOOLS.python.version.replace(/\./g, "\\.")} `, "m"));
    assert.match(readFileSync(new URL("./requirements/debugpy.txt", import.meta.url), "utf8"), new RegExp(`^debugpy==${PINS.debugpy.replace(/\./g, "\\.")} `, "m"));
  });
});

test("typst row: only with a shark-overdrive data folder, and never worse than warn", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { checkOverdrive } = await import("./doctor.mjs");
  const plugins = mkdtempSync(join(tmpdir(), "shark-data-"));
  const data = join(plugins, "shark-shark-skills");
  mkdirSync(data);
  const env = { PATH: "/nonexistent", HOME: plugins };
  assert.deepEqual(checkOverdrive({ env, data }), []);
  mkdirSync(join(plugins, "shark-overdrive-shark-skills"));
  const rows = checkOverdrive({ env, data, root: plugins });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].item, "typst");
  assert.equal(rows[0].status, "warn");
  assert.match(rows[0].fix.command, /install-tools\.sh.* typst$/);
});

describe("local files", () => {
  // Owner, 2026-11-29: this machine's rows live in .shark/local/, which git must ignore; the rest of .shark/ (rules,
  // baseline) is committed. Safe for every install: only a real leak is "missing" (doctor's exit code), so an update
  // never turns a working project's doctor run red.
  const local = (r) => byItem(r, "local files ignored");
  const run = (files) => doctor(repo({ "a.py": "x = 1\n", ...files }), { env: bin({}), smoke: false });
  test("no .shark/local/ yet and no ignore line: warn, with the line to add", () => {
    const r = run({});
    assert.equal(local(r).status, "warn");
    assert.match(local(r).fix.command, /Add `\.shark\/local\/` to \.gitignore/);
  });
  test(".shark/local/ has a file that git would commit: missing", () => {
    const r = run({ ".shark/local/AGENTS.md": "## Commands\n" });
    assert.equal(local(r).status, "missing");
  });
  test("ignored, also by a line for all of .shark/: ok", () => {
    assert.equal(local(run({ ".gitignore": ".shark/local/\n" })).status, "ok");
    assert.equal(local(run({ ".gitignore": ".shark/\n", ".shark/local/AGENTS.md": "## Commands\n" })).status, "ok");
  });
  test("an old-name local file: warn that names the move; it still works", () => {
    const r = run({ ".gitignore": ".shark/local/\nAGENTS.local.md\n", "AGENTS.local.md": "## Commands\n" });
    assert.equal(local(r).status, "warn");
    assert.match(local(r).detail, /move AGENTS\.local\.md to \.shark\/local\/AGENTS\.md/);
  });
  test("not a git repository: nothing to commit, ok", () => {
    const dir = mkdtempSync(join(tmpdir(), "doctor-nogit-"));
    assert.equal(checkLocalFiles(dir).status, "ok");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("agent worktrees", () => {
  const trees = (r) => byItem(r, "worktrees ignored");
  const run = (files) => doctor(repo({ "a.py": "x = 1\n", ...files }), { env: bin({}), smoke: false });
  test("no .claude/worktrees/ yet and no ignore line: warn, with the line to add", () => {
    const r = run({});
    assert.equal(trees(r).status, "warn");
    assert.match(trees(r).fix.command, /Add `\.claude\/worktrees\/` to \.gitignore/);
  });
  test(".claude/worktrees/ has a file that git would commit: missing", () => {
    assert.equal(trees(run({ ".claude/worktrees/lane-a/a.py": "x = 2\n" })).status, "missing");
  });
  test("ignored, also by a line for all of .claude/: ok", () => {
    assert.equal(trees(run({ ".gitignore": ".claude/worktrees/\n" })).status, "ok");
    assert.equal(trees(run({ ".gitignore": ".claude/\n", ".claude/worktrees/lane-a/a.py": "x = 2\n" })).status, "ok");
  });
  test("not a git repository: nothing to commit, ok", () => {
    const dir = mkdtempSync(join(tmpdir(), "doctor-nogit-"));
    assert.equal(checkWorktreesIgnored(dir).status, "ok");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("security analyzer for each main language", () => {
  // Seen 2026-11-29: Go, Java or Rust code got no security check, and the grade said A+. doctor names the tested
  // analyzer of each main language, or says that none is tested. Always a warn, never missing: an update never turns
  // a working project's doctor run red.
  const sec = (r, lang) => byItem(r, `security: ${lang}`);
  const pyFiles = { "a.py": "x = 1\n", "b.py": "x = 1\n", "c.py": "x = 1\n" };
  const goFiles = { "go.mod": "module x\n", "a.go": "package a\n", "b.go": "package a\n", "c.go": "package a\n" };
  test("Go with no covering row: warn, with the pinned gosec install and the analyze:full row", () => {
    const r = doctor(repo({ ...goFiles, "AGENTS.md": AGENTS("| `analyze:full` | `lizard --csv .` | |") }), { env: bin({}), smoke: false });
    assert.equal(sec(r, "go").status, "warn");
    assert.match(sec(r, "go").fix.command, /go install github\.com\/securego\/gosec\/v2\/cmd\/gosec@v2\.30\.0/);
    assert.match(sec(r, "go").fix.command, /gosec -fmt sarif -no-fail \.\/\.\.\./);
  });
  test("Go with gosec in analyze:full: ok", () => {
    const row = "| `analyze:full` | `gosec -fmt sarif -no-fail ./...` and `lizard --csv .` | |";
    const r = doctor(repo({ ...goFiles, "AGENTS.md": AGENTS(row) }), { env: bin({ gosec: "echo 2.30.0" }), smoke: false });
    assert.equal(sec(r, "go").status, "ok");
  });
  test("a row names the analyzer, but it is not installed: warn with the install, not ok", () => {
    const row = "| `analyze:full` | `gosec -fmt sarif -no-fail ./...` and `lizard --csv .` | |";
    const r = doctor(repo({ ...goFiles, "AGENTS.md": AGENTS(row) }), { env: bin({}), smoke: false });
    assert.equal(sec(r, "go").status, "warn");
    assert.match(sec(r, "go").detail, /gosec is in analyze:full, but it is not installed/);
    assert.match(sec(r, "go").fix.command, /go install github\.com\/securego\/gosec/);
  });
  test("a runner (npx, uvx) starts the analyzer: ok, doctor does not check what the runner downloads", () => {
    const row = "| `analyze:full` | `uvx bandit -f sarif -q -r .` | |";
    const r = doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS(row) }), { env: bin({}), smoke: false });
    assert.equal(sec(r, "python").status, "ok");
  });
  test("the starter rules cover Python also when the bandit of a row is not installed", () => {
    const row = "| `analyze:full` | `opengrep scan -f .shark/rules .` and `bandit -f sarif -q -r .` | |";
    const r = doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS(row), ".shark/rules/sec-python.yaml": "rules:\n  - id: x\n    languages: [python]\n" }), { env: bin({}), smoke: false });
    assert.equal(sec(r, "python").status, "ok");
  });
  // Seen 2026-12-01 (eval init-tools): before init adds the rows and the rules, doctor suggested bandit. Init added its
  // row, the install failed, and the smoke check and the baseline failed with it.
  test("no analyze row yet and shark has starter rules for the language: no other analyzer is suggested", () => {
    assert.equal(sec(doctor(repo(pyFiles), { env: bin({}), smoke: false }), "python"), undefined);
  });
  test("the bandit install is one install-tools.sh command, with no chain, in both items", () => {
    const data = tmp();
    const dataRe = data.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const proposed = sec(doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS("| `analyze:full` | `lizard --csv .` | |") }), { env: bin({}, { data }), smoke: false }), "python").fix;
    assert.match(proposed.command, new RegExp(`Install into shark tool folder: sh "[^"]+install-tools\\.sh" --dir "${dataRe}" bandit; only when`), proposed.command);
    assert.ok(!proposed.command.includes("&&") && !proposed.command.includes("pip"), proposed.command);
    const named = sec(doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS("| `analyze:full` | `bandit -f sarif -q -r .` | |") }), { env: bin({}, { data }), smoke: false }), "python").fix;
    assert.match(named.command, new RegExp(`install-tools\\.sh" --dir "${dataRe}" bandit$`), named.command);
    assert.equal(named.scope, "shark tool folder");
  });
  test("the gosec install names its scope as the GOPATH/bin of the user, in both items", () => {
    const proposed = sec(doctor(repo({ ...goFiles, "AGENTS.md": AGENTS("| `analyze:full` | `lizard --csv .` | |") }), { env: bin({}), smoke: false }), "go").fix;
    assert.match(proposed.command, /^Install into user \(GOPATH\/bin\): go install /);
    const row = "| `analyze:full` | `gosec -fmt sarif -no-fail ./...` and `lizard --csv .` | |";
    const named = sec(doctor(repo({ ...goFiles, "AGENTS.md": AGENTS(row) }), { env: bin({}), smoke: false }), "go").fix;
    assert.equal(named.scope, "user (GOPATH/bin)");
  });
  test("the python3 check runs when the only install is bandit", () => {
    const row = "| `analyze:full` | `bandit -f sarif -q -r .` | |";
    const dir = repo({ ...pyFiles, "AGENTS.md": AGENTS(row), ".venv/bin/python": "#!/bin/sh\necho 1.8.22\n" });
    chmodSync(join(dir, ".venv/bin/python"), 0o755);
    const r = doctor(dir, { env: bin({}, { data: tmp() }), smoke: false });
    assert.equal(byItem(r, "python: debugpy").status, "ok");
    assert.ok(byItem(r, "python3 venv"));
  });
  // D-20261201-343a (round 2 lane 3 D1): a python3 older than 3.10 cannot run the bandit install.
  describe("bandit needs Python 3.10", () => {
    const row = "| `analyze:full` | `bandit -f sarif -q -r .` | |";
    const python = (version) => ({ python3: `echo ${version}` });
    const banditItem = (r) => sec(r, "python");
    test("python3 3.9 gives the need of Python 3.10, in the detail and in the text of the fix, with no install-tools command", () => {
      const r = doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS(row) }), { env: bin(python("3.9.6")), smoke: false });
      assert.match(banditItem(r).detail, /bandit needs Python 3\.10 or later, but python3 is 3\.9\.6/);
      assert.match(banditItem(r).fix.command, /^Install Python 3\.10 or later \(python3 is 3\.9\.6\)/);
      assert.ok(!banditItem(r).fix.command.includes("install-tools.sh"));
    });
    test("the proposed bandit row has the same need", () => {
      const r = doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS("| `analyze:full` | `lizard --csv .` | |") }), { env: bin(python("3.9.6")), smoke: false });
      assert.match(banditItem(r).fix.command, /^Install Python 3\.10 or later/);
    });
    test("python3 3.10 keeps the install-tools.sh command", () => {
      const r = doctor(repo({ ...pyFiles, "AGENTS.md": AGENTS(row) }), { env: bin(python("3.10.4")), smoke: false });
      assert.match(banditItem(r).fix.command, /install-tools\.sh/);
    });
  });
  // D-20261201-09a1: a security item is only a warn, so what its install needs is not more than that.
  test("no python3: only a warn while bandit is the one install that needs it, missing when debugpy needs it too", () => {
    const files = { ...pyFiles, "AGENTS.md": AGENTS("| `analyze:full` | `bandit -f sarif -q -r .` | |") };
    const missing = doctor(repo(files), { env: bin({}), smoke: false });
    assert.equal(byItem(missing, "python: debugpy").status, "missing");
    assert.equal(byItem(missing, "python3 venv").status, "missing");
    const dir = repo({ ...files, ".venv/bin/python": "#!/bin/sh\necho 1.8.22\n" });
    chmodSync(join(dir, ".venv/bin/python"), 0o755);
    const suggested = doctor(dir, { env: bin({}), smoke: false });
    assert.equal(byItem(suggested, "python: debugpy").status, "ok");
    assert.equal(byItem(suggested, "python3 venv").status, "warn");
  });
  test("a language with no starter rules and no tested analyzer: warn that security is not checked, and how to add rules", () => {
    const r = doctor(repo({ "a.rb": "puts 1\n", "b.rb": "puts 2\n", "c.rb": "puts 3\n", "AGENTS.md": AGENTS("| `analyze:full` | `lizard --csv .` | |") }), { env: bin({}), smoke: false });
    assert.equal(sec(r, "ruby").status, "warn");
    assert.match(sec(r, "ruby").detail, /not checked/);
    assert.match(sec(r, "ruby").detail, /rule-authoring\.md/);
    assert.equal(byItem(r, "rules: ruby").status, "warn");
  });
  // T-20261204-1687: a Rust project got "security not checked" and no rules to add.
  test("a Rust project gets the Rust starter rules to add, and no security warn before it has a row", () => {
    const r = doctor(repo({ "a.rs": "fn a() {}\n", "b.rs": "fn b() {}\n", "c.rs": "fn c() {}\n" }), { env: bin({}), smoke: false });
    assert.equal(byItem(r, "rules: sec-rust.yaml").status, "missing");
    assert.match(byItem(r, "rules: sec-rust.yaml").fix.command, /health\.mjs" rules add$/);
    assert.equal(sec(r, "rust"), undefined);
    assert.equal(byItem(r, "rules: rust"), undefined);
  });
});

describe("fullscreen TUI for the shark-overdrive side pane", () => {
  // Owner, 2026-11-29: the side pane needs the fullscreen TUI; init turns it on for this project on this machine
  // (.claude/settings.local.json) after the user says yes. Only ever a warn: the classic renderer still works.
  const setup = (files = {}, env = {}) => {
    const plugins = mkdtempSync(join(tmpdir(), "shark-data-"));
    const data = join(plugins, "shark-shark-skills");
    mkdirSync(data);
    mkdirSync(join(plugins, "shark-overdrive-shark-skills"));
    const root = tmp();
    write(root, files);
    return checkOverdrive({ env: { PATH: "/nonexistent", HOME: root, ...env }, data, root }).find((i) => i.item === "fullscreen TUI");
  };
  test("not set: warn, with the setting and the file to write it to", () => {
    const r = setup();
    assert.equal(r.status, "warn");
    assert.match(r.fix.command, /"tui": "fullscreen".*\.claude\/settings\.local\.json/);
  });
  test("set in this project's local settings, project settings or user settings: ok", () => {
    assert.equal(setup({ ".claude/settings.local.json": '{ "tui": "fullscreen" }' }).status, "ok");
    assert.equal(setup({ ".claude/settings.json": '{ "tui": "fullscreen" }' }).status, "ok");
    assert.equal(setup({ ".claude/settings.json": "{}" }, { CLAUDE_CODE_NO_FLICKER: "1" }).status, "ok");
  });
  test("the file with the highest priority decides: local, then project, then user", () => {
    const r = setup({ ".claude/settings.local.json": '{ "tui": "default" }', ".claude/settings.json": '{ "tui": "fullscreen" }' });
    assert.equal(r.status, "warn");
    assert.match(r.detail, /settings\.local\.json.*default/);
  });
  test("CLAUDE_CODE_NO_FLICKER=0 turns it off for the session: warn that names it", () => {
    const r = setup({ ".claude/settings.json": '{ "tui": "fullscreen" }' }, { CLAUDE_CODE_NO_FLICKER: "0" });
    assert.equal(r.status, "warn");
    assert.match(r.detail, /CLAUDE_CODE_NO_FLICKER=0/);
  });
  test("iTerm2 tmux -CC keeps the classic renderer; the fix names the variable", () => {
    assert.match(setup().detail, /flicker-free/);
    assert.match(setup().detail, /tmux -CC.*CLAUDE_CODE_NO_FLICKER=1/);
  });
  test("forced classic by CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: warn that names it", () => {
    const r = setup({ ".claude/settings.local.json": '{ "tui": "fullscreen" }' }, { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1" });
    assert.equal(r.status, "warn");
    assert.match(r.detail, /CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN/);
  });
});

// Decision D-20261129-29e5 (2026-11-29): Node's default test output prints its counts mid-output on a failure, so a
// `| tail` cuts them and shark records the run as not counted. doctor suggests the TAP reporter, whose counts come last.
describe("test summary", () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "doctor-tests-"));
    dirs.push(d);
    return d;
  };
  test("a node --test row without a reporter: warn, with the TAP fix", () => {
    const [it] = checkTestSummary(dir(), { "gate:fast": ["node --test"] });
    assert.equal(it.status, "warn");
    assert.match(it.fix.command, /--test-reporter=tap/);
  });
  test("npm test that runs node --test in package.json: warn, naming package.json", () => {
    const d = dir();
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    const [it] = checkTestSummary(d, { "gate:fast": ["npm test"] });
    assert.equal(it.status, "warn");
    assert.match(it.fix.command, /package\.json/);
  });
  test("a reporter is set: ok; no node --test at all: no item", () => {
    assert.equal(checkTestSummary(dir(), { "gate:fast": ["node --test --test-reporter=tap"] })[0].status, "ok");
    assert.deepEqual(checkTestSummary(dir(), { "gate:fast": ["pytest -q"] }), []);
  });
});

// Seen 2026-12-01: the side pane ran, and doctor showed no overdrive row: Claude Code makes a data folder only for a
// plugin that uses one, so the folder does not tell that the mod is there.
describe("shark-overdrive: is it there", () => {
  const items = ({ installed, ...o } = {}) => {
    const config = tmp();
    if (installed) write(config, { "plugins/installed_plugins.json": JSON.stringify({ version: 2, plugins: installed }) });
    const data = join(config, "plugins", "data", "shark-shark-skills");
    mkdirSync(data, { recursive: true });
    return checkOverdrive({ env: { PATH: "/nonexistent", HOME: config, CLAUDE_CONFIG_DIR: config }, data, root: tmp(), ...o }).map((i) => i.item);
  };
  test("installed from a marketplace, with no data folder", () => {
    assert.ok(items({ installed: { "shark-overdrive@shark-skills": [{}] } }).includes("fullscreen TUI"));
  });
  test("loaded with --plugin-dir: init and doctor say so with --overdrive", () => {
    assert.ok(items({ overdrive: true }).includes("fullscreen TUI"));
    const dir = repo({ "a.py": "x = 1\n" });
    assert.match(main(["--no-smoke", "--overdrive"], dir).text, /fullscreen TUI/);
  });
  test("not there: no row", () => {
    assert.deepEqual(items({ installed: { "shark@shark-skills": [{}] } }), []);
    assert.deepEqual(items(), []);
  });
  // D-20261130-df31: init offers the add-on, in Claude Code only, and only from the marketplace that shark came from.
  describe("the offer to install it", () => {
    const offer = (env = {}, o = {}) => {
      const config = tmp();
      const pluginRoot = join(config, "plugins", "cache", "shark-skills", "shark", "0.3.3");
      mkdirSync(pluginRoot, { recursive: true });
      return checkOverdrive({ env: { PATH: "/nonexistent", CLAUDE_CONFIG_DIR: config, ...env }, data: join(config, "plugins", "data", "shark-x"), root: tmp(), pluginRoot, ...o });
    };
    test("in Claude Code: an ok row with the install command, so doctor's exit code stays", () => {
      const [row, ...rest] = offer({ CLAUDECODE: "1" });
      assert.deepEqual([row.item, row.status, rest.length], ["shark-overdrive", "ok", 0]);
      assert.equal(row.fix.command, "claude plugin install shark-overdrive@shark-skills");
    });
    test("not in Claude Code, shark loaded from a folder, or the add-on is there: no offer", () => {
      assert.deepEqual(offer(), []);
      assert.deepEqual(offer({ CLAUDECODE: "1" }, { pluginRoot: tmp() }), []);
      assert.ok(!offer({ CLAUDECODE: "1" }, { overdrive: true }).some((i) => i.item === "shark-overdrive"));
    });
    test("a marketplace name that is not a plain name: no offer", () => {
      const root = join(tmp(), "plugins", "cache", "a b; rm", "shark", "1");
      mkdirSync(root, { recursive: true });
      assert.deepEqual(offer({ CLAUDECODE: "1" }, { pluginRoot: root }), []);
    });
  });
  test("a plugin list that is not JSON: no row and no crash", () => {
    const config = tmp();
    write(config, { "plugins/installed_plugins.json": "{" });
    assert.deepEqual(checkOverdrive({ env: { PATH: "/nonexistent", CLAUDE_CONFIG_DIR: config }, data: join(config, "plugins", "data", "shark-x"), root: tmp() }), []);
  });
});

// D-20261130-cd90: Claude Code reads the options of a mod from the user settings only.
describe("shark-overdrive: its settings", () => {
  const board = (files = {}, user = null) => {
    const config = tmp();
    const root = tmp();
    write(root, files);
    if (user) write(config, { "settings.json": JSON.stringify(user) });
    return checkOverdrive({ env: { PATH: "/nonexistent", CLAUDE_CONFIG_DIR: config }, data: join(config, "plugins", "data", "shark-x"), root, overdrive: true }).find((i) => i.item === "overdrive settings");
  };
  const options = (o) => ({ pluginConfigs: { "shark-overdrive": { options: o } } });
  test("options in a project file have no effect: warn that names the file", () => {
    const r = board({ ".claude/settings.local.json": JSON.stringify(options({ layout: "mini" })) });
    assert.equal(r.status, "warn");
    assert.match(r.detail, /\.claude\/settings\.local\.json.*no effect/);
    assert.match(r.fix.command, /\/shark-settings/);
  });
  test("options in the user settings, or none: ok, and the detail says if the board opens at start", () => {
    assert.match(board({}, options({ panesOnStartup: true })).detail, /opens at start/);
    const off = board();
    assert.equal(off.status, "ok");
    assert.match(off.detail, /\/shark-pane.*\/shark-settings/);
  });
});
