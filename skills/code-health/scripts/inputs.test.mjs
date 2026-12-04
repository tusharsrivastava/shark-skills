import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { analysisInputs } from "./inputs.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}
function folder(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "inputs-")));
  dirs.push(dir);
  write(dir, files);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

describe("analysisInputs: the list is complete", () => {
  const outside = folder({ "lint.mjs": "1\n" });
  const root = folder({ "rules/a.yaml": "a\n", "sec.sh": "true\n", "src/a.py": "1\n" });
  const isListed = (...cmds) => analysisInputs(root, cmds).isListed;

  test("the analyzers of the kit with local rules, also behind a runner, and a script outside the project", () => {
    for (const cmd of [
      "opengrep scan --quiet -f rules --sarif-output={out} {file}", "semgrep --config=rules/a.yaml --sarif {file}", "uv run lizard --csv {file}", "python3 -m lizard --csv {file} | sort",
      "bandit -f sarif -q {file}", `node ${outside}/lint.mjs {file}`, "cat rules/a.yaml",
    ]) assert.equal(isListed(cmd), true, cmd);
  });
  test("not when the command can read other files: a script of the project, another tool, rules from the network, a variable", () => {
    for (const cmd of [
      "sh sec.sh {file}", "npx eslint {file}", "./sec.sh {file}", "npm run lint", "semgrep --config p/python {file}", "semgrep --config auto -f rules {file}", "opengrep scan {file}", "opengrep scan -f . {file}",
      "opengrep scan -f $RULES {file}", "opengrep scan -f ~/rules {file}", "cd src; lizard --csv {file}", "git diff", "node -r ./hook.js {file}", `node ${root}/sec.sh {file}`,
    ]) assert.equal(isListed(cmd), false, cmd);
    assert.equal(isListed("lizard --csv {file}", "npx eslint {file}"), false, "one command is enough");
  });
});

describe("analysisInputs: the stamp changes with", () => {
  const changes = (cmd, files, edit) => {
    const root = folder(files);
    const before = analysisInputs(root, [cmd]).stamp;
    assert.equal(analysisInputs(root, [cmd]).stamp, before);
    edit(root);
    return analysisInputs(root, [cmd]).stamp !== before;
  };

  test("an edited or a new rule in a folder that the command names, also behind a link", () => {
    const rule = { "rules/deep/a.yaml": "a\n", "real/b.yaml": "b\n" };
    const cmd = "opengrep scan -f rules {file}";
    assert.ok(changes(cmd, rule, (d) => write(d, { "rules/deep/a.yaml": "longer\n" })));
    assert.ok(changes(cmd, rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("uv run opengrep scan --config=rules {file}", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("opengrep scan -f 'rules' {file}", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("bash -c 'opengrep scan -f rules {file}'", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    const linked = folder(rule);
    symlinkSync(join(linked, "real"), join(linked, "rules", "link"));
    const before = analysisInputs(linked, [cmd]).stamp;
    write(linked, { "real/b.yaml": "longer\n" });
    assert.notEqual(analysisInputs(linked, [cmd]).stamp, before);
  });

  test("a configuration file that the tool finds itself", () => {
    const tool = "npx eslint {file}";
    for (const name of ["tool.json", ".eslintrc", "eslint.config.js", "pyproject.toml", "setup.cfg"]) {
      assert.ok(changes(tool, { [name]: "a\n" }, (d) => write(d, { [name]: "b\n" })), name);
      assert.ok(changes(tool, {}, (d) => write(d, { [name]: "b\n" })), `new ${name}`);
    }
    // D-20261203-298b: a configuration in a folder that the row does not name is not read.
    assert.equal(changes(tool, { "sub/.ruff.toml": "a\n" }, (d) => write(d, { "sub/.ruff.toml": "b\n" })), false);
    assert.ok(changes("bandit -q {file}", {}, (d) => write(d, { ".bandit": "x\n" })));
  });

  test("not with source code, documents or the kit's own records", () => {
    for (const name of ["a.py", "README.md", ".shark/health-baseline.json"]) assert.equal(changes("npx eslint {file}", { [name]: "a\n" }, (d) => write(d, { [name]: "b\n" })), false, name);
    assert.equal(changes("lizard --csv .", { "a.json": "a\n" }, (d) => write(d, { "a.json": "b\n" })), false, "a tool without such a configuration");
  });
});

// D-20261201-0bd7, round 2 F4, round 1 F8: the stamp reads the content of the inputs, and never source code.
describe("analysisInputs: what the stamp reads", () => {
  const DEPCRUISE = "npx depcruise --output-type sarif src";
  const stampAfter = (cmd, files, edit) => {
    const root = folder(files);
    const before = analysisInputs(root, [cmd]).stamp;
    edit(root);
    return [before, analysisInputs(root, [cmd]).stamp];
  };
  const touch = (root, name) => utimesSync(join(root, name), new Date(1e12), new Date(1e12));

  test("a source folder in a row is not a tool input", () => {
    const [before, after] = stampAfter(DEPCRUISE, { "src/a.ts": "a\n", "src/b.ts": "b\n" }, (d) => write(d, { "src/b.ts": "changed\n" }));
    assert.equal(after, before);
  });

  test("the stamp reads content, not time", () => {
    const files = { "src/a.ts": "a\n", ".shark/rules/x.yml": "x\n", "src/data.json": "{}\n" };
    const [before, after] = stampAfter(DEPCRUISE, files, (d) => ["src/a.ts", ".shark/rules/x.yml", "src/data.json"].forEach((f) => touch(d, f)));
    assert.equal(after, before);
  });

  test("a changed rule makes each review stale", () => {
    const files = { ".shark/rules/x.yml": "x\n", "own/r.yml": "r\n" };
    for (const edited of [".shark/rules/x.yml", "own/r.yml"]) {
      const [before, after] = stampAfter("opengrep scan -f own {file}", files, (d) => write(d, { [edited]: "changed\n" }));
      assert.notEqual(after, before, edited);
    }
  });

  test("a configuration inside a source folder is an input", () => {
    const [before, after] = stampAfter(DEPCRUISE, { "src/a.ts": "a\n", "src/.dependency-cruiser.json": "{}\n" }, (d) => write(d, { "src/.dependency-cruiser.json": '{"a":1}\n' }));
    assert.notEqual(after, before);
  });

  // T-20261203-c747, D-20261203-298b: writing evals/attestation.json made each review stale (configChanged).
  test("a tool that is not known reads the configuration at the root and in the folders that its row names, not elsewhere", () => {
    const files = { "src/a.ts": "a\n", ".dependency-cruiser.cjs": "1\n", "evals/attestation.json": "{}\n", "src/.dependency-cruiser.json": "{}\n" };
    const [before, after] = stampAfter(DEPCRUISE, files, (d) => write(d, { "evals/attestation.json": '{"a":1}\n' }));
    assert.equal(after, before, "a config file in a folder that the row does not name");
    const [rootBefore, rootAfter] = stampAfter(DEPCRUISE, files, (d) => write(d, { ".dependency-cruiser.cjs": "2\n" }));
    assert.notEqual(rootAfter, rootBefore, "a config file at the root");
  });

  test("a file too large to hash keeps size and time", () => {
    const big = "x".repeat(2 * 1024 * 1024);
    const [before, after] = stampAfter("opengrep scan -f own {file}", { "own/big.yml": big }, (d) => touch(d, "own/big.yml"));
    assert.notEqual(after, before);
  });

  test("thousands of source files in a folder do not make the list incomplete, thousands of data files do", () => {
    const root = folder({ "src/a.ts": "a\n" });
    for (let i = 0; i < 6000; i++) writeFileSync(join(root, "src", `f${i}.ts`), "x\n");
    assert.equal(analysisInputs(root, ["cat src"]).isListed, true);
    for (let i = 0; i < 6000; i++) writeFileSync(join(root, "src", `f${i}.json`), "{}\n");
    assert.equal(analysisInputs(root, ["cat src"]).isListed, false);
  });

  test("the folder that a row excludes is no input, and a file that it ignores is", () => {
    const files = { "rules/a.yaml": "a\n", "evals/a.json": "a\n", "skip/b.json": "b\n", ".ignore": "x\n" };
    for (const exclude of ["--exclude evals", "--exclude=evals", "--exclude-dir evals", "--exclude 'evals'"]) {
      const cmd = `opengrep scan -f rules ${exclude} {file}`;
      const [before, after] = stampAfter(cmd, files, (d) => write(d, { "evals/a.json": "changed\n", "evals/new.json": "n\n" }));
      assert.equal(after, before, exclude);
    }
    const kept = "opengrep scan -f rules --exclude skip --ignore-path .ignore {file}";
    const [before, after] = stampAfter(kept, files, (d) => write(d, { ".ignore": "changed\n" }));
    assert.notEqual(after, before, "a file of --ignore-path");
    const [same, still] = stampAfter(kept, files, (d) => write(d, { "skip/b.json": "changed\n" }));
    assert.equal(still, same, "the other excluded folder");
  });

  test("thousands of data files in an excluded folder do not make the list incomplete", () => {
    const root = folder({ "rules/a.yaml": "a\n" });
    mkdirSync(join(root, "evals"));
    for (let i = 0; i < 6000; i++) writeFileSync(join(root, "evals", `f${i}.json`), "{}\n");
    assert.equal(analysisInputs(root, ["opengrep scan -f rules {file}", "cat evals"]).isListed, false, "named as an input");
    assert.equal(analysisInputs(root, ["opengrep scan -f rules --exclude evals {file}"]).isListed, true);
  });

  test("the stamp is computed one time for each run", () => {
    const root = folder({ "tool.json": "a\n", "d/a.json": "a\n" });
    const run = {};
    const first = analysisInputs(root, [DEPCRUISE], run).stamp;
    write(root, { "tool.json": "changed\n" });
    assert.equal(analysisInputs(root, [DEPCRUISE], run).stamp, first, "the same run keeps its value");
    assert.notEqual(analysisInputs(root, [DEPCRUISE], {}).stamp, first, "another run reads again");
  });
});

// Seen 2026-12-01: a folder of an eval run that only its sandbox may read made the grade of this repository fail (EACCES).
describe("what this user may not read", { skip: process.getuid?.() === 0 && "root reads every file" }, () => {
  test("it is no input: no error, and a change of the permission changes the stamp", () => {
    const root = folder({ "conf/a.yaml": "a\n", "conf/sealed/b.yaml": "b\n", "conf/secretless.yaml": "c\n" });
    const cmd = "opengrep scan -f conf {file}";
    const all = analysisInputs(root, [cmd]).stamp;
    chmodSync(join(root, "conf/sealed"), 0o000);
    chmodSync(join(root, "conf/secretless.yaml"), 0o000);
    try {
      const inputs = analysisInputs(root, [cmd]);
      assert.equal(inputs.isListed, true);
      assert.notEqual(inputs.stamp, all);
    } finally {
      chmodSync(join(root, "conf/sealed"), 0o755);
      chmodSync(join(root, "conf/secretless.yaml"), 0o644);
    }
    assert.equal(analysisInputs(root, [cmd]).stamp, all);
  });
});
