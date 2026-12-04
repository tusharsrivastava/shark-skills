import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { depcruiseToSarif, isDepcruise } from "./depcruise2sarif.mjs";
import { category, flatten } from "./sarif.mjs";

const REAL = readFileSync(fileURLToPath(new URL("./testdata/depcruise.json", import.meta.url)), "utf8");
const SOURCES = {
  "skills/init/scripts/doctor.mjs":
    'import { s } from "../../code-health/scripts/sarif.mjs";\nimport { h } from "../../../hooks/h.mjs";\nimport { y } from "./b.mjs";\nimport { t } from "../../code-health/scripts/sarif.test.mjs";\n',
};
const read = (f) => SOURCES[f] ?? null;

describe("isDepcruise", () => {
  test("the JSON reporter's output is recognised; SARIF, Lizard and other JSON are not", () => {
    assert.equal(isDepcruise(REAL), true);
    assert.equal(isDepcruise('{"version":"2.1.0","runs":[]}'), false);
    assert.equal(isDepcruise("NLOC,CCN,token\n"), false);
    assert.equal(isDepcruise('{"summary":{}}'), false);
    assert.equal(isDepcruise(""), false);
  });
});

describe("depcruiseToSarif", () => {
  test("one arch result for each violation, at the importing file, with the rule name and the target", () => {
    const log = depcruiseToSarif(JSON.parse(REAL), read);
    const findings = flatten(log, { root: "/r" });
    assert.equal(findings.length, 8);
    assert.ok(findings.every((f) => category(f) === "arch"), "every finding counts as architecture, not security");
    const hook = findings.find((f) => f.ruleId === "arch-hooks-are-outer");
    assert.equal(hook.file, "skills/init/scripts/doctor.mjs");
    assert.equal(hook.level, "error");
    assert.match(hook.message, /skills\/init\/scripts\/doctor\.mjs imports hooks\/h\.mjs/);
    assert.equal(hook.line, 2, "the line of the import, found in the source");
  });
  test("an import line that cannot be found falls back to line 1; an npm target is named as written", () => {
    const log = depcruiseToSarif(JSON.parse(REAL), () => null);
    assert.equal(log.runs[0].results.length, 8, "the converter keeps every violation");
    const findings = flatten(log, { root: "/r" });
    assert.ok(findings.every((f) => f.line === 1));
    assert.equal(findings.length, 7, "flatten keeps one finding per rule, file and line: two on line 1 merge");
    const npm = findings.find((f) => f.ruleId === "arch-node-builtins-only");
    assert.match(npm.message, /imports lodash/);
  });
  test("a cycle names the whole loop", () => {
    const cycle = flatten(depcruiseToSarif(JSON.parse(REAL), read), { root: "/r" }).find((f) => f.ruleId === "arch-no-circular");
    assert.match(cycle.message, /cycle: skills\/init\/scripts\/b\.mjs -> skills\/init\/scripts\/doctor\.mjs -> skills\/init\/scripts\/b\.mjs/);
  });
  test("warn and info map to SARIF warning and note; no violation gives an empty run", () => {
    const one = (severity) => ({ modules: [], summary: { violations: [{ type: "dependency", from: "a.mjs", to: "b.mjs", rule: { name: "r", severity } }] } });
    assert.equal(depcruiseToSarif(one("warn"), read).runs[0].results[0].level, "warning");
    assert.equal(depcruiseToSarif(one("info"), read).runs[0].results[0].level, "note");
    const empty = depcruiseToSarif({ modules: [], summary: { violations: [] } }, read);
    assert.deepEqual(empty.runs[0].results, []);
    assert.equal(empty.runs[0].tool.driver.name, "dependency-cruiser");
  });
});
