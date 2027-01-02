import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./debugger-server.sh", import.meta.url));
const SERVER = "@debugmcp/mcp-debugger";
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "debugger-server-")));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A PATH with an npx that records its folder and arguments, then runs the command of `-c` with the stub server. */
function stubNpx() {
  const bin = join(tmp, "bin");
  const server = join(tmp, "server.cjs");
  mkdirSync(bin, { recursive: true });
  writeFileSync(server, "console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), env: process.env }));\n");
  writeFileSync(join(bin, "mcp-debugger"), `#!/bin/sh\nexec node "${server}" "$@"\n`);
  writeFileSync(join(bin, "npx"), `#!/bin/sh\npwd > "${tmp}/npx-cwd"\nprintf '%s\\n' "$@" > "${tmp}/npx-args"\nfor last; do :; done\nexport npm_config_call="$last" npm_config_package=p npm_config_local_prefix=l npm_config_yes=true INIT_CWD=i npm_config_offline=true\nexec sh -c "$last"\n`);
  for (const f of ["mcp-debugger", "npx"]) chmodSync(join(bin, f), 0o755);
  return bin;
}

const PATH = [stubNpx(), process.env.PATH].join(delimiter);
const lines = (name) => readFileSync(join(tmp, name), "utf8").trim().split("\n");

describe("the start script of the debugger server", () => {
  const project = join(tmp, "a project $HOME");
  mkdirSync(project, { recursive: true });
  const start = (...args) => JSON.parse(execFileSync("sh", [SCRIPT, ...args], { cwd: project, env: { ...process.env, PATH }, encoding: "utf8" }));

  test("npx runs in the kit, and the server runs in the project with its arguments", () => {
    const got = start("9.9.9", "stdio", "--log-file", ".claude/mcp-debugger.log");
    assert.deepEqual([got.cwd, got.args], [project, ["stdio", "--log-file", ".claude/mcp-debugger.log"]]);
    assert.equal(realpathSync(lines("npx-cwd")[0]), realpathSync(fileURLToPath(new URL(".", import.meta.url))));
    assert.deepEqual(lines("npx-args").slice(0, 3), ["-y", "-p", `${SERVER}@9.9.9`]);
  });
  test("the server does not get the npm settings of this npx, so a debugged npm or npx works as in a shell", () => {
    const { env } = start("9.9.9", "stdio");
    for (const key of ["npm_config_call", "npm_config_package", "npm_config_local_prefix", "npm_config_yes", "npm_config_offline", "INIT_CWD", "SHARK_PROJECT"]) assert.equal(env[key], undefined, key);
  });
  test("--installed never installs", () => {
    start("--installed", "9.9.9", "--help");
    assert.deepEqual(lines("npx-args").slice(0, 4), ["--offline", "--no", "-p", `${SERVER}@9.9.9`]);
  });
});

describe("the start script with the real npx", () => {
  test("a project that needs another Node version does not stop npx; a server that is not installed gives 1 and installs nothing", () => {
    const project = join(tmp, "web");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ devEngines: { runtime: { name: "node", version: "^1", onFail: "error" } } }));
    const r = spawnSync("sh", [SCRIPT, "--installed", "9.9.9", "--help"], { cwd: project, env: { ...process.env, npm_config_cache: join(tmp, "cache") }, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /npm (error|ERR!)/);
    assert.doesNotMatch(r.stderr, /EBADDEVENGINES/);
    assert.ok(!existsSync(join(tmp, "cache/_npx")) || readdirSync(join(tmp, "cache/_npx"), { recursive: true }).every((name) => !name.includes("node_modules")));
  });
});
