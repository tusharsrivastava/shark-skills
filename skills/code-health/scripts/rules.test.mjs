import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { toolEnv } from "./toolenv.mjs";

const RULES = fileURLToPath(new URL("../rules/", import.meta.url));
const env = toolEnv();
const opengrep = spawnSync("opengrep", ["--version"], { env, encoding: "utf8" });
const hasOpengrep = opengrep.status === 0;

// The starter rules with test cases (rules/cases/<rule file>.<ext>, the ruleid: and ok: notes of Semgrep tests).
// T-20261204-b883: a false positive that the product bench found became a case.
/** A case for a path filter of the rules (a test file): `opengrep --test` ignores path filters, so a normal scan must find nothing. */
const isPathCase = (name) => /\.(test|spec)\./.test(name);

const withCases = readdirSync(RULES)
  .filter((f) => f.endsWith(".yaml"))
  .map((f) => ({ rules: f, cases: readdirSync(join(RULES, "cases")).filter((c) => c.startsWith(f.replace(/\.yaml$/, "."))) }))
  .filter((r) => r.cases.length);

for (const { rules, cases } of withCases) {
  test(`the cases of ${rules} pass`, { skip: hasOpengrep ? false : "opengrep is not installed" }, () => {
    for (const c of cases) {
      assert.ok(existsSync(join(RULES, "cases", c)));
      if (isPathCase(c)) {
        const r = spawnSync("opengrep", ["scan", "--quiet", "--disable-version-check", "--json", "--config", rules, join("cases", c)], { cwd: RULES, env, encoding: "utf8" });
        assert.deepEqual(JSON.parse(r.stdout).results.map((x) => `${x.check_id}:${x.start.line}`), [], c);
        continue;
      }
      const r = spawnSync("opengrep", ["scan", "--test", "--quiet", "--disable-version-check", "--config", rules, join("cases", c)], { cwd: RULES, env, encoding: "utf8" });
      assert.equal(r.status, 0, `${c}: ${r.stdout}${r.stderr}`);
    }
  });
}
