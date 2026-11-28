import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { coveredLanguages, mainLanguages, SECURITY_TOOLS, securityGaps } from "./languages.mjs";

// Seen 2026-11-29: the kit ships opengrep starter rules for Python and JS/TS only. On a Go project, opengrep ran with
// no rule for Go (and a Lizard-only row ran no security check at all), and the grade said security A+.

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function rules(files) {
  const dir = mkdtempSync(join(tmpdir(), "langs-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe("mainLanguages", () => {
  test("a language with at least 10% of the source files and 3 files", () => {
    const files = [...Array(20).fill("a.go"), ...Array(3).fill("b.py"), "c.rb"];
    assert.deepEqual(mainLanguages(files), ["go", "python"]);
  });
  test("a small project (no language with 3 files): its largest language is the main one", () => {
    // Seen 2026-11-29: a 2-file JS project with no rule had no main language, so security graded A+ again.
    assert.deepEqual(mainLanguages(["src/a.js", "test/a.test.js", "README.md"]), ["javascript"]);
    assert.deepEqual(mainLanguages(["README.md"]), []);
  });
  test("JavaScript and TypeScript count together as one language for security", () => {
    assert.deepEqual(mainLanguages(["a.ts", "b.tsx", "c.js", "d.mjs"]), ["javascript"]);
  });
});

describe("coveredLanguages", () => {
  test("opengrep and semgrep cover the languages of their rule files", () => {
    const root = rules({ ".shark/rules/go.yaml": "rules:\n  - id: x\n    languages: [go]\n", ".shark/rules/py.yaml": "rules:\n  - id: y\n    languages:\n      - python\n" });
    assert.deepEqual([...coveredLanguages(["opengrep scan --quiet -f .shark/rules --sarif-output={out} ."], root)].sort(), ["go", "python"]);
    assert.deepEqual([...coveredLanguages(["semgrep --config .shark/rules/go.yaml --sarif ."], root)], ["go"]);
  });
  test("bandit covers Python, gosec covers Go, Lizard covers nothing", () => {
    assert.deepEqual([...coveredLanguages(["bandit -f sarif -q -r ."], "/x")], ["python"]);
    assert.deepEqual([...coveredLanguages(["gosec -fmt sarif -no-fail ./..."], "/x")], ["go"]);
    assert.deepEqual([...coveredLanguages(["lizard --csv ."], "/x")], []);
  });
  test("an unknown tool (CodeQL, a custom SARIF script) is trusted to cover every language", () => {
    assert.equal(coveredLanguages(["node scripts/my-sast.mjs ."], "/x").has("*"), true);
  });
});

describe("securityGaps", () => {
  test("a Go project with only the Python and JS starter rules: Go is not checked", () => {
    const root = rules({ ".shark/rules/py.yaml": "rules:\n  - id: y\n    languages: [python]\n" });
    const files = Array(10).fill("pkg/a.go");
    assert.deepEqual(securityGaps(files, ["opengrep scan -f .shark/rules ."], root), ["go"]);
    assert.deepEqual(securityGaps(files, ["opengrep scan -f .shark/rules .", "gosec -fmt sarif -no-fail ./..."], root), []);
  });
  test("a Lizard-only row checks no language; no row at all is not a gap (the grade already says the row is missing)", () => {
    assert.deepEqual(securityGaps(Array(5).fill("a.py"), ["lizard --csv ."], "/x"), ["python"]);
    assert.deepEqual(securityGaps(Array(5).fill("a.py"), [], "/x"), []);
  });
});

describe("SECURITY_TOOLS", () => {
  test("each suggested tool names its rows; a tool that cannot check one file has no file row", () => {
    assert.match(SECURITY_TOOLS.python.full, /^bandit -f sarif -q -r \.$/);
    assert.match(SECURITY_TOOLS.python.file, /\{file\}/);
    assert.match(SECURITY_TOOLS.go.full, /^gosec -fmt sarif -no-fail \.\/\.\.\.$/);
    assert.equal(SECURITY_TOOLS.go.file, null);
  });
});
