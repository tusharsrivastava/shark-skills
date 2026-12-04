import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { importLinterToSarif, isImportLinter, unreadContracts } from "./importlinter2sarif.mjs";
import { category, flatten } from "./sarif.mjs";

const data = (name) => readFileSync(fileURLToPath(new URL(`./testdata/${name}`, import.meta.url)), "utf8");
const BROKEN = data("import-linter-broken.txt");
const KEPT = data("import-linter-kept.txt");
const FILES = new Set(["app/db/repo.py", "app/domain/model.py", "app/web/views.py", "src/pkg/core/__init__.py"]);
const read = (f) => (FILES.has(f) ? "x = 1\n" : null);

describe("isImportLinter", () => {
  test("the report of lint-imports is recognised, broken or kept; other output is not", () => {
    assert.equal(isImportLinter(BROKEN), true);
    assert.equal(isImportLinter(KEPT), true);
    assert.equal(isImportLinter('{"version":"2.1.0","runs":[]}'), false);
    assert.equal(isImportLinter("NLOC,CCN,token\n"), false);
    assert.equal(isImportLinter(""), false);
  });
});

describe("importLinterToSarif", () => {
  test("one arch result for each broken import chain, at the importing module's file and line", () => {
    const findings = flatten(importLinterToSarif(BROKEN, read), { root: "/r" });
    assert.equal(findings.length, 5);
    assert.ok(findings.every((f) => category(f) === "arch"), "every finding counts as architecture");
    const at = findings.map((f) => `${f.ruleId} ${f.file}:${f.line}`).sort();
    assert.deepEqual(at, [
      "arch-web-does-not-touch-db app/db/repo.py:1",
      "arch-web-does-not-touch-db app/db/repo.py:2",
      "arch-web-over-domain-over-db app/db/repo.py:1",
      "arch-web-over-domain-over-db app/db/repo.py:2",
      "arch-web-over-domain-over-db app/domain/model.py:1",
    ]);
  });

  test("the message names the rule and the whole chain of an indirect import", () => {
    const results = importLinterToSarif(BROKEN, read).runs[0].results;
    const indirect = results.find((r) => r.ruleId === "arch-web-does-not-touch-db" && r.locations[0].physicalLocation.region.startLine === 2);
    assert.equal(indirect.message.text, "app.db is not allowed to import app.web: app.db.repo -> app.domain.model -> app.web.views (Web does not touch db).");
  });

  test("all contracts kept: no results", () => {
    assert.equal(importLinterToSarif(KEPT, read).runs[0].results.length, 0);
  });

  // Found 2026-12-01 (review F6): a contract whose text has no import lines was dropped, so a broken check had no break.
  const report = (broken, text) => `Contracts: 0 kept, ${broken} broken.\n\n\n----------------\nBroken contracts\n----------------\n\n${text}`;
  const CYCLE = "No cycles\n---------\n\nNo cycles are allowed in app.\n\n- .blue -> .green (3 imports)\n\n\n";
  const LAYERS = "Layers\n------\n\napp.db is not allowed to import app.web:\n\n- app.db.repo -> app.web.views (l.1)\n\n\n";
  const found = (text) => flatten(importLinterToSarif(text, read), { root: "/r" });

  test("a broken contract that cannot be read is one result, at the import-linter configuration, and is named as unread", () => {
    const text = report(2, CYCLE + LAYERS);
    const config = (f) => (f === "setup.cfg" ? "[importlinter]\n" : null);
    assert.deepEqual(flatten(importLinterToSarif(text, config), { root: "/r" }).map((f) => `${f.ruleId} ${f.file}`).sort(), ["arch-layers app/db/repo.py", "arch-no-cycles setup.cfg"]);
    assert.deepEqual(unreadContracts(text), ["No cycles"]);
    assert.deepEqual(unreadContracts(BROKEN), []);
    assert.deepEqual(unreadContracts(KEPT), []);
  });

  test("never fewer results than broken contracts: a report without its details, and contracts of one name", () => {
    assert.equal(found("Contracts: 0 kept, 3 broken.\n").length, 3);
    assert.equal(unreadContracts("Contracts: 0 kept, 3 broken.\n").length, 3);
    assert.equal(found(report(2, CYCLE + CYCLE)).length, 2);
    assert.equal(found(report(3, LAYERS)).length, 3);
  });

  test("a module is a file, a package's __init__.py, or the same under src/; else the guessed .py path", () => {
    const text = (mod) => `Contracts: 0 kept, 1 broken.\n\nBroken contracts\n----------------\n\nC\n-\n\nx is not allowed to import y:\n\n- ${mod} -> y (l.4)\n`;
    const uri = (mod) => importLinterToSarif(text(mod), read).runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri;
    assert.equal(uri("app.db.repo"), "app/db/repo.py");
    assert.equal(uri("pkg.core"), "src/pkg/core/__init__.py");
    assert.equal(uri("not.there"), "not/there.py");
  });
});
