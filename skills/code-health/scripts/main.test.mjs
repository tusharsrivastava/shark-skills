import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isMain } from "./main.mjs";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "shark-main-"));
  dirs.push(dir);
  return dir;
}

const AGENTS = "# AGENTS.md\n\n## Secrets\n\n- Never read or write: `.env`. The only exception: `.env.example`.\n";

/** Runs the hook at `hook` for a read of `.env` in a project that has the secrets rule. */
function denyEnv(hook) {
  const project = scratch();
  writeFileSync(join(project, "AGENTS.md"), AGENTS);
  const input = JSON.stringify({ cwd: project, tool_name: "Read", tool_input: { file_path: ".env" } });
  return spawnSync("node", [hook], { input, env: { ...process.env, CLAUDE_PROJECT_DIR: project }, encoding: "utf8" });
}

describe("isMain", () => {
  test("is false for a module that is imported (the test is the script)", () => {
    assert.equal(isMain(new URL("./main.mjs", import.meta.url).href), false);
  });

  test("is false, without a throw, when argv[1] is missing or cannot be resolved", () => {
    const real = process.argv[1];
    try {
      process.argv[1] = "";
      assert.equal(isMain(import.meta.url), false);
      process.argv[1] = join(scratch(), "gone.mjs");
      assert.equal(isMain(import.meta.url), false);
    } finally {
      process.argv[1] = real;
    }
  });

  test("is true through a symbolic link and through a folder with a space", () => {
    const dir = scratch();
    const spaced = join(dir, "a folder");
    mkdirSync(spaced);
    writeFileSync(join(spaced, "probe.mjs"), `import { isMain } from ${JSON.stringify(new URL("./main.mjs", import.meta.url).href)};\nconsole.log(isMain(import.meta.url));\n`);
    symlinkSync(join(spaced, "probe.mjs"), join(dir, "link.mjs"));
    for (const script of [join(spaced, "probe.mjs"), join(dir, "link.mjs")]) {
      assert.equal(spawnSync("node", [script], { encoding: "utf8" }).stdout.trim(), "true", script);
    }
  });
});

describe("the secrets guard started in a way that is not the plain path", () => {
  const hook = join(REPO, "hooks/deny-secrets.mjs");

  test("refuses through a symbolic link", () => {
    const link = join(scratch(), "guard.mjs");
    symlinkSync(hook, link);
    assert.equal(denyEnv(link).status, 2);
  });

  test("refuses from a folder with a space", () => {
    const root = join(scratch(), "my kit");
    mkdirSync(join(root, "hooks"), { recursive: true });
    cpSync(join(REPO, "hooks/deny-secrets.mjs"), join(root, "hooks/deny-secrets.mjs"));
    cpSync(join(REPO, "skills/code-health/scripts"), join(root, "skills/code-health/scripts"), { recursive: true });
    assert.equal(denyEnv(join(root, "hooks/deny-secrets.mjs")).status, 2);
  });

  test("an imported module does not run", () => {
    const result = spawnSync("node", ["-e", `import(${JSON.stringify(hook)}).then(() => console.log("loaded"))`], { input: "", encoding: "utf8" });
    assert.equal(result.stdout.trim(), "loaded");
    assert.equal(result.status, 0);
  });
});
