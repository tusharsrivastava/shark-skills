import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_BUDGETS } from "../skills/code-health/scripts/health.mjs";
import { sectionOf } from "../skills/code-health/scripts/project.mjs";
import { PINS } from "../skills/init/scripts/doctor.mjs";

// D-20261130-5124: a fact that must exist in two places (a manifest, a document, another language) has a test here that
// fails when the copies differ. The audit of 2026-11-30 found these pairs without one.
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const rowsOf = (text) => text.split("\n").filter((l) => /^\| `/.test(l)).map((l) => l.split("|").slice(1).map((c) => c.trim().replace(/^`|`$/g, "")));

describe("budgets", () => {
  test("AGENTS.md lists every budget with the default of the code, and no other", () => {
    const table = Object.fromEntries(rowsOf(sectionOf(read("AGENTS.md"), "Quality budgets")).map(([key, value]) => [key, value]));
    assert.deepEqual(table, Object.fromEntries(Object.entries(DEFAULT_BUDGETS).map(([key, value]) => [key, String(value)])));
  });
});

describe("the settings of the mod", () => {
  const manifest = JSON.parse(read("mods/shark-overdrive/.claude-plugin/plugin.json")).userConfig;
  const pane = [...read("mods/shark-overdrive/src/model/settings.ts").matchAll(/\{ key: '(\w+)',.*?fallback: ('[^']*'|true|false|\d+)(?:, \w+: [^}]*)? \}/g)];
  const value = (text) => (text.startsWith("'") ? text.slice(1, -1) : JSON.parse(text));
  test("the manifest and the pane have the same fields and defaults", () => {
    const fields = Object.fromEntries(pane.map(([, key, text]) => [key, value(text)]));
    assert.deepEqual(fields, Object.fromEntries(Object.entries(manifest).map(([key, f]) => [key, f.default])));
  });
  test("the README of the mod lists the same fields and defaults", () => {
    const shown = Object.fromEntries(rowsOf(sectionOf(read("mods/shark-overdrive/README.md"), "Settings")).map(([key, text]) => [key, text]));
    const want = (v) => (typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "number" ? String(v) : v);
    assert.deepEqual(shown, Object.fromEntries(Object.entries(manifest).map(([key, f]) => [key, want(f.default)])));
  });
});

describe("pinned versions", () => {
  const version = (path, pattern) => pattern.exec(read(path))?.[1];
  const docker = (name) => version("evals/docker/Dockerfile", new RegExp(`^ARG ${name}=v?(\\S+)$`, "m"));
  test("opengrep, lizard and typst: doctor, the installers and the eval image", () => {
    const installer = (path) => version(path, /^version=v?(\S+)$/m);
    assert.deepEqual([installer("skills/code-health/scripts/install-opengrep.sh"), docker("OPENGREP_VERSION")], [PINS.opengrep, PINS.opengrep]);
    assert.equal(docker("LIZARD_VERSION"), PINS.lizard);
    assert.equal(installer("skills/init/scripts/install-typst.sh"), PINS.typst);
  });
  const claude = JSON.parse(read(".claude-plugin/plugin.json"));
  const serverArgs = (servers) => servers["mcp-debugger"].args;
  const shared = JSON.parse(read(".mcp.json")).mcpServers;
  test("mcp-debugger: the option of the Claude plugin, the file of the other tools and the eval image", () => {
    const tested = claude.userConfig.mcpDebuggerVersion.default;
    assert.match(tested, /^\d+\.\d+\.\d+$/);
    assert.deepEqual([version(".mcp.json", /mcp-debugger@([\d.]+)"/), docker("MCP_DEBUGGER_VERSION")], [tested, tested]);
  });
  test("mcp-debugger: Claude Code starts the version of the option through the start script, with the arguments of the other tools", () => {
    const { command, args: [script, version, ...rest] } = claude.mcpServers["mcp-debugger"];
    assert.deepEqual([command, script, version], ["sh", "${CLAUDE_PLUGIN_ROOT}/skills/debug-rca/scripts/debugger-server.sh", "${user_config.mcpDebuggerVersion}"]);
    assert.deepEqual(rest, serverArgs(shared).slice(2));
  });
  test("mcp-debugger: the file of the other tools holds no variable, because Codex gives it to the server as text", () => {
    assert.doesNotMatch(read(".mcp.json"), /\$\{/);
    assert.equal(JSON.parse(read(".codex-plugin/plugin.json")).mcpServers, "./.mcp.json");
  });
});

describe("generated files", () => {
  test("each generated file that .gitattributes names exists", () => {
    const named = read(".gitattributes").split("\n").filter((l) => /\slinguist-generated=true$/.test(l)).map((l) => l.split(/\s/)[0]);
    assert.ok(named.length > 0);
    for (const path of named) assert.doesNotThrow(() => read(path), path);
  });
});

// D-20261201-0278: the repository has one version, and its tag is that number.
describe("the version", () => {
  const manifest = (folder) => JSON.parse(read(join(folder, ".claude-plugin/plugin.json")));
  const { plugins } = JSON.parse(read(".claude-plugin/marketplace.json"));
  test("each plugin of the marketplace has the version of shark", () => {
    const versions = Object.fromEntries(plugins.map((p) => [p.name, manifest(p.source).version]));
    assert.deepEqual(versions, Object.fromEntries(plugins.map((p) => [p.name, manifest(".").version])));
  });
  test("the Codex manifest has the name and the version of shark", () => {
    const { name, version } = JSON.parse(read(".codex-plugin/plugin.json"));
    assert.deepEqual({ name, version }, { name: manifest(".").name, version: manifest(".").version });
  });
  test("the marketplace names no version of its own", () => {
    assert.deepEqual(plugins.filter((p) => "version" in p), []);
  });
});

describe("the documents", () => {
  test("no text says that the main session never writes code: the direct path does", () => {
    for (const path of ["README.md", "docs/architecture.md", "AGENTS.md"]) assert.doesNotMatch(read(path), /main session never writes code/i, path);
  });
  test("CI runs the pane tests and the architecture check", () => {
    const ci = read(".github/workflows/checks.yml");
    assert.match(ci, /claude plugin test mods\/shark-overdrive/);
    assert.match(ci, /depcruise --config \.dependency-cruiser\.cjs .*skills hooks mods/);
  });
});
