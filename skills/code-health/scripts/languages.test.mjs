import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checksOf, coveredLanguages, isSource, LANGS, mainLanguages, SECURITY_TOOLS, securityGaps } from "./languages.mjs";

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

  // Found 2026-12-01 (review F5): Lizard behind a runner counted as an unknown tool, so security graded A+.
  const BEHIND = [
    "python3 -m TOOL", "python3 -I -m TOOL", ".venv/bin/python3.12 -m TOOL", "uv run TOOL", "uv run --with x --python 3.12 -m TOOL", "uv tool run TOOL", "uvx --from x TOOL",
    "poetry run TOOL", "poetry -C sub run TOOL", "pipx run TOOL", "pipx run --spec x==1 TOOL", "npx -y TOOL@1", "env A=1 TOOL", "A=1 nice -n 5 TOOL", "timeout -k 5 60 TOOL",
    "bash -c 'cd src; TOOL . 2>&1 | sort'", 'sh -c "uv run TOOL ."', "git ls-files -z | xargs -0 -n 50 TOOL",
  ];
  const behind = (tool) => BEHIND.map((cmd) => [cmd, coveredLanguages([cmd.replace("TOOL", tool)], "/x")]);
  test("a tool behind a runner is the same tool: Lizard covers nothing, bandit covers Python only", () => {
    for (const [cmd, langs] of behind("lizard")) assert.deepEqual([...langs], [], cmd);
    for (const [cmd, langs] of behind("bandit")) assert.deepEqual([...langs], ["python"], cmd);
  });
  test("a tool behind a runner that is not known: Lizard still covers nothing", () => {
    assert.deepEqual([...coveredLanguages(["docker run --rm img lizard --csv ."], "/x")], []);
    assert.deepEqual([...coveredLanguages(["make lizard"], "/x")], []);
  });
  test("a shell text with two tools covers what both cover; rule files are read there too", () => {
    const root = rules({ "r/go.yaml": "rules:\n  - languages: [go]\n" });
    assert.deepEqual([...coveredLanguages(["bash -c 'lizard --csv .; uv run opengrep scan -f r .; bandit -r .'"], root)].sort(), ["go", "python"]);
  });
  test("checksOf: the complexity and the security part of a command, the same for every reader", () => {
    assert.deepEqual(checksOf("uv run lizard --csv ."), { complexity: true, security: false });
    assert.deepEqual(checksOf("opengrep scan -f rules/lizard.yaml ."), { complexity: false, security: true });
    assert.deepEqual(checksOf("bash -c 'lizard .; bandit -r .'"), { complexity: true, security: true });
    assert.deepEqual(checksOf("node scripts/sast.mjs"), { complexity: false, security: true });
  });
});

describe("securityGaps", () => {
  test("a Go project with only the Python and JS starter rules: Go is not checked", () => {
    const root = rules({ ".shark/rules/py.yaml": "rules:\n  - id: y\n    languages: [python]\n" });
    const files = Array(10).fill("pkg/a.go");
    assert.deepEqual(securityGaps(files, ["opengrep scan -f .shark/rules ."], root), ["go"]);
    assert.deepEqual(securityGaps(files, ["opengrep scan -f .shark/rules .", "gosec -fmt sarif -no-fail ./..."], root), []);
  });
  test("the shipped Go and Rust starter rules cover Go and Rust", () => {
    const root = rules({});
    mkdirSync(join(root, ".shark"));
    cpSync(fileURLToPath(new URL("../rules/", import.meta.url)), join(root, ".shark/rules"), { recursive: true });
    const files = [...Array(10).fill("pkg/a.go"), ...Array(10).fill("src/a.rs")];
    assert.deepEqual(securityGaps(files, ["opengrep scan -f .shark/rules ."], root), []);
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

// Seen 2026-11-30: the source files came from a second list that had PHP, Swift and others; a PHP project then had no
// main language, so no gap, and security graded A+ with Python rules only. LANGS is the one list now.
describe("one language list", () => {
  test("each source file has exactly one language", () => {
    const names = "py pyi js mjs cjs jsx ts tsx mts cts go rs java kt kts scala rb php cs c h cc cpp cxx hpp swift m mm lua dart vue svelte sol ex exs erl";
    for (const ext of names.split(" ")) {
      const file = `src/a.${ext}`;
      assert.equal(isSource(file), true, ext);
      assert.equal(Object.values(LANGS).filter((re) => re.test(file)).length, 1, ext);
      assert.equal(mainLanguages([file]).length, 1, ext);
    }
    assert.equal(isSource("README.md"), false);
  });

  test("a PHP project with Python rules only is not checked; PHP rules close the gap", () => {
    const root = rules({ "py.yaml": "rules:\n  - languages: [python]\n", "php.yaml": "rules:\n  - languages: [php]\n" });
    const files = Array(3).fill("a.php");
    assert.deepEqual(securityGaps(files, ["opengrep scan -f py.yaml ."], root), ["php"]);
    assert.deepEqual(securityGaps(files, ["opengrep scan -f php.yaml ."], root), []);
  });

  // Measured 2026-11-30 with opengrep: a java rule reads no .kt file, a c rule no .cpp file, a js rule no .vue file.
  test("a rule covers its own language only: Kotlin is not Java, C++ is not C, Vue is not JavaScript", () => {
    const root = rules({ "r.yaml": "rules:\n  - languages: [java, c, javascript]\n", "own.yaml": "rules:\n  - languages: [kotlin, cpp]\n" });
    const gaps = (ext, file = "r.yaml") => securityGaps(Array(3).fill(`a.${ext}`), [`opengrep scan -f ${file} .`], root);
    assert.deepEqual([gaps("kt"), gaps("cpp"), gaps("vue")], [["kotlin"], ["cpp"], ["vue"]]);
    assert.deepEqual([gaps("java"), gaps("c"), gaps("ts")], [[], [], []]);
    assert.deepEqual([gaps("kt", "own.yaml"), gaps("cpp", "own.yaml")], [[], []]);
  });

  // Measured 2026-11-30: a javascript rule reads .ts files; a typescript rule reads only .ts files.
  test("TypeScript-only rules cover a TypeScript project, and not one with JavaScript", () => {
    const root = rules({ "ts.yaml": "rules:\n  - languages: [typescript]\n", "js.yaml": "rules:\n  - languages: [javascript]\n" });
    const gaps = (files, rule) => securityGaps(files, [`opengrep scan -f ${rule} .`], root);
    assert.deepEqual([gaps(["a.ts", "b.ts", "c.tsx"], "ts.yaml"), gaps(["a.ts", "b.js", "c.js"], "ts.yaml")], [[], ["javascript"]]);
    assert.deepEqual([gaps(["a.ts", "b.ts"], "js.yaml"), gaps(["a.js"], "js.yaml")], [[], []]);
  });

  test("a C++ project's .h files are C++ headers, not a second language", () => {
    assert.deepEqual(mainLanguages(["a.cpp", "b.cpp", "c.cpp", "a.h", "b.h", "c.h"]), ["cpp"]);
    assert.deepEqual(mainLanguages(["a.c", "b.c", "a.h"]), ["c"]);
  });
});
